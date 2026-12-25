import {
  applyResourceFrame,
  resourceViewState,
  type ResourceView
} from '@quirky/plugin-sdk/live-resources'

const RESOURCE = { provider: 'quirky.pipelines', type: 'run' }
const SCHEMAS = [1]
const RETRY_DELAYS_MS = [0, 1000, 2000, 5000, 10_000]
/** The host drops the answer to a running call when it gives the panel a new session. */
const LOST_ANSWER_MS = 30_000
/** These can pass while a held run may still be shown. */
const PASSING_REASONS = ['not_enabled', 'provider_failed', 'too_many_subscriptions']
const RUN_IS_GONE = ['missing', 'replaced', 'revoked']

type Fields = Readonly<Record<string, unknown>>
type Invoke = (command: string, input: object) => Promise<unknown>

export type RunState = {
  /**
   * `fallback` means that nothing live is available, so read the run with `panel.get` instead.
   * `unavailable` means that nothing about the run may be shown any more.
   */
  phase: 'loading' | 'live' | 'stale' | 'reconnecting' | 'fallback' | 'unavailable'
  /** A short code from the host or provider, for a phase that has one. */
  reason: string | null
  /** The last valid revision. Null when there is none, or when it may no longer be shown. */
  run: Fields | null
  stages: { summary: Fields; detail: Fields | null }[]
  /** When the host last confirmed what is shown, in this device's time. */
  checkedAt: number | null
}

function fields(value: unknown): Fields {
  return typeof value === 'object' && value !== null ? { ...value } : {}
}

function hasDetail(stage: Fields): boolean {
  return Object.values(fields(stage.totals)).some((total) => total !== 0)
}

/**
 * Follows the one run on screen through the panel's own commands. `pause` it while the panel is
 * hidden and `close` it for good. The host decides on every call whether the run may still be shown.
 */
export class RunFollower {
  private readonly projectKey: string
  private readonly runId: string
  private readonly invoke: Invoke
  private readonly onState: (state: RunState) => void
  private view: ResourceView | null = null
  private phase: RunState['phase'] = 'loading'
  private reason: string | null = null
  private checkedAt: number | null = null
  /** Each stage's checks, sessions and decisions, by stage ID. */
  private readonly details = new Map<string, Fields>()
  /** Stages whose detail has to be read, each with the summary that asked for it. */
  private readonly outdated = new Map<string, Fields>()
  private reading: symbol | null = null
  private subscription: string | null = null
  /** Tells the running loop from one that was paused while it waited. */
  private turn: symbol | null = null
  private failures = 0
  private endWait: () => void = () => {}
  private expiryTimer?: ReturnType<typeof setTimeout>
  private isClosed = false

  constructor(
    target: { projectKey: string; runId: string },
    invoke: Invoke,
    onState: (state: RunState) => void
  ) {
    this.projectKey = target.projectKey
    this.runId = target.runId
    this.invoke = invoke
    this.onState = onState
  }

  /** Starts, or starts again at once, from the held revision if there is one. */
  start(): void {
    if (this.isClosed) {
      return
    }
    this.pause()
    const turn = Symbol('turn')
    this.turn = turn
    this.failures = 0
    this.report(this.view ? 'reconnecting' : 'loading')
    void this.follow(turn)
  }

  /** Releases the host's subscription. The view stays until its own expiry. */
  pause(): void {
    this.turn = null
    this.reading = null
    this.endWait()
    this.release()
  }

  close(): void {
    this.isClosed = true
    this.pause()
    this.drop()
  }

  private async follow(turn: symbol): Promise<void> {
    while (turn === this.turn) {
      try {
        const answer = await Promise.race([this.ask(turn), this.wait(LOST_ANSWER_MS)])
        if (turn === this.turn) {
          this.endWait()
          this.accept(fields(answer))
        }
      } catch (error) {
        if (turn === this.turn) {
          this.endWait()
          if (String(error).includes('scope_denied')) {
            this.end('unavailable', 'revoked')
          } else {
            this.retry()
          }
        }
      }
      if (turn === this.turn && this.failures > 0) {
        await this.wait(RETRY_DELAYS_MS[Math.min(this.failures, RETRY_DELAYS_MS.length) - 1])
      }
    }
  }

  private async ask(turn: symbol): Promise<Fields> {
    const { subscription } = this
    const answer = fields(await this.invoke('panel.follow', this.request()))
    if (turn !== this.turn && !subscription) {
      // It was paused before it knew this ID.
      this.unfollow(answer.subscription)
    }
    return answer
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms)
      this.endWait = () => {
        clearTimeout(timer)
        resolve()
      }
    })
  }

  private request(): object {
    const { projectKey, runId, subscription, view } = this
    return {
      projectKey,
      runId,
      ...(subscription ? { subscription } : view ? { since: view.cursor } : {})
    }
  }

  private accept(answer: Fields): void {
    if (typeof answer.subscription === 'string') {
      this.subscription = answer.subscription
    }
    const at = typeof answer.at === 'number' ? answer.at : Date.now()
    switch (answer.status) {
      case 'frame':
        this.apply(answer.frame, at)
        break
      case 'waiting':
        this.confirm(at)
        break
      case 'unavailable':
        this.refuse(String(answer.reason))
        break
      default:
        this.retry()
    }
  }

  private apply(frame: unknown, at: number): void {
    const { projectKey, runId: key } = this
    const next = applyResourceFrame(this.view, frame, {
      resource: { ...RESOURCE, key, projectKey },
      schemas: SCHEMAS
    })
    if (next.status === 'updated') {
      this.noteChangedStages(next.view)
      this.view = next.view
      clearTimeout(this.expiryTimer)
      this.expiryTimer = setTimeout(() => this.expire(), next.view.expiresAt - at)
      this.confirm(at)
      return
    }
    const { reason } = next
    if (reason !== 'gap') {
      this.drop()
    }
    if (RUN_IS_GONE.includes(reason)) {
      this.end('unavailable', reason)
    } else if (reason.startsWith('unsupported')) {
      this.end('fallback', reason)
    } else {
      this.retry()
    }
  }

  /** The host checked access again for this answer, even when it brought nothing new. */
  private confirm(at: number): void {
    this.failures = 0
    if (!this.view) {
      return
    }
    this.checkedAt = Date.now()
    const { health } = this.view
    const isCurrent = health.state === 'healthy' && resourceViewState(this.view, at) === 'current'
    this.report(isCurrent ? 'live' : 'stale', health.reason)
    void this.readDetails()
  }

  private refuse(reason: string): void {
    if (this.view && PASSING_REASONS.includes(reason)) {
      this.retry()
    } else {
      this.end(RUN_IS_GONE.includes(reason) ? 'unavailable' : 'fallback', reason)
    }
  }

  private noteChangedStages({ records }: ResourceView): void {
    for (const [id, stage] of records) {
      if (id === 'run' || stage === this.view?.records.get(id)) {
        continue
      }
      const stageId = String(stage.stageId)
      if (hasDetail(stage)) {
        this.outdated.set(stageId, stage)
      } else {
        this.details.set(stageId, {})
      }
    }
  }

  /** One read at a time. Stages that change meanwhile share the next one. */
  private async readDetails(): Promise<void> {
    if (this.reading) {
      return
    }
    const { projectKey, runId } = this
    const reading = Symbol('reading')
    this.reading = reading
    while (this.outdated.size > 0) {
      const wanted = new Map(this.outdated)
      const answer = await this.invoke('panel.stages', {
        projectKey,
        runId,
        stageIds: [...wanted.keys()]
      }).catch(() => null)
      if (reading !== this.reading) {
        return
      }
      if (!answer) {
        // They stay outdated, so the next answer from the host reads them again.
        break
      }
      const { stages } = fields(answer)
      for (const stage of Array.isArray(stages) ? stages : []) {
        const detail = fields(stage)
        this.details.set(String(detail.stageId), detail)
      }
      for (const [stageId, summary] of wanted) {
        if (this.outdated.get(stageId) === summary) {
          this.outdated.delete(stageId)
        }
      }
      this.report(this.phase, this.reason)
    }
    this.reading = null
  }

  /** Subscribes again from the held revision, because an answer may have been lost on the way. */
  private retry(): void {
    this.failures += 1
    this.release()
    this.report('reconnecting')
  }

  private end(phase: 'fallback' | 'unavailable', reason: string): void {
    this.pause()
    this.drop()
    this.report(phase, reason)
  }

  private expire(): void {
    this.drop()
    this.report('reconnecting')
  }

  private drop(): void {
    clearTimeout(this.expiryTimer)
    this.reading = null
    this.view = null
    this.checkedAt = null
    this.details.clear()
    this.outdated.clear()
  }

  private release(): void {
    this.unfollow(this.subscription)
    this.subscription = null
  }

  /** If the host never hears of it, the lease ends the subscription after a minute. */
  private unfollow(subscription: unknown): void {
    if (typeof subscription === 'string') {
      const { projectKey } = this
      this.invoke('panel.unfollow', { projectKey, subscription }).catch(() => {})
    }
  }

  private report(phase: RunState['phase'], reason: string | null = null): void {
    if (this.isClosed) {
      return
    }
    this.phase = phase
    this.reason = reason
    const records = [...(this.view?.records ?? [])]
    this.onState({
      phase,
      reason,
      run: this.view?.records.get('run') ?? null,
      stages: records
        .flatMap(([id, summary]) =>
          id === 'run' ? [] : [{ summary, order: Number(summary.ordinal) }]
        )
        .sort((left, right) => left.order - right.order)
        .map(({ summary }) => ({
          summary,
          detail: this.details.get(String(summary.stageId)) ?? null
        })),
      checkedAt: this.checkedAt
    })
  }
}
