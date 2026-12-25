import {
  applyResourceFrame,
  resourceViewState,
  type ResourceView
} from '@quirky/plugin-sdk/live-resources'

const PROVIDER = 'quirky.pipelines'
const SCHEMAS = [1]
const RETRY_DELAYS_MS = [0, 1000, 2000, 5000, 10_000]
/** The host drops the answer to a running call when it gives the panel a new session. */
const LOST_ANSWER_MS = 30_000
/** These can pass while a held run may still be shown. */
const PASSING_REASONS = ['not_enabled', 'provider_failed', 'too_many_subscriptions']
const IS_GONE = ['missing', 'replaced', 'revoked']

export type Fields = Readonly<Record<string, unknown>>
export type Invoke = (command: string, input: object) => Promise<unknown>
export type ResourceTarget = { projectKey: string; type: string; key: string }

export type ResourceState = {
  /**
   * `fallback` means that nothing live is available. `unavailable` means that nothing about the
   * resource may be shown any more.
   */
  phase: 'loading' | 'live' | 'stale' | 'reconnecting' | 'fallback' | 'unavailable'
  /** A short code from the host or provider, for a phase that has one. */
  reason: string | null
  /** The last valid revision. Null when there is none, or when it may no longer be shown. */
  view: ResourceView | null
  /** When the host last confirmed what is shown, in this device's time. */
  checkedAt: number | null
}

export function fields(value: unknown): Fields {
  return typeof value === 'object' && value !== null ? { ...value } : {}
}

/**
 * Follows one live resource through the panel's own commands. `pause` it while the panel is hidden
 * and `close` it for good. The host decides on every call whether it may still be shown.
 */
export class ResourceFollower {
  private readonly target: ResourceTarget
  private readonly invoke: Invoke
  private readonly onState: (state: ResourceState) => void
  private view: ResourceView | null = null
  private checkedAt: number | null = null
  private subscription: string | null = null
  /** Tells the running loop from one that was paused while it waited. */
  private turn: symbol | null = null
  private failures = 0
  private endWait: () => void = () => {}
  private expiryTimer?: ReturnType<typeof setTimeout>
  private isClosed = false

  constructor(target: ResourceTarget, invoke: Invoke, onState: (state: ResourceState) => void) {
    this.target = target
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
    const { target, subscription, view } = this
    return {
      ...target,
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
    const next = applyResourceFrame(this.view, frame, {
      resource: { ...this.target, provider: PROVIDER },
      schemas: SCHEMAS
    })
    if (next.status === 'updated') {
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
    if (IS_GONE.includes(reason)) {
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
  }

  private refuse(reason: string): void {
    if (this.view && PASSING_REASONS.includes(reason)) {
      this.retry()
    } else {
      this.end(IS_GONE.includes(reason) ? 'unavailable' : 'fallback', reason)
    }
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
    this.view = null
    this.checkedAt = null
  }

  private release(): void {
    this.unfollow(this.subscription)
    this.subscription = null
  }

  /** If the host never hears of it, the lease ends the subscription after a minute. */
  private unfollow(subscription: unknown): void {
    if (typeof subscription === 'string') {
      const { projectKey } = this.target
      this.invoke('panel.unfollow', { projectKey, subscription }).catch(() => {})
    }
  }

  private report(phase: ResourceState['phase'], reason: string | null = null): void {
    if (!this.isClosed) {
      const { view, checkedAt } = this
      this.onState({ phase, reason, view, checkedAt })
    }
  }
}
