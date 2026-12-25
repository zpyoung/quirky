import { queueClaimKey } from '../../shared/fork-loops/adaptive-evidence-groups'
import { decideNext, type LoopAction } from '../../shared/fork-loops/loop-decision'
import { ADAPTIVE_PAUSE_DETAIL_TEXT } from '../../shared/fork-loops/adaptive-loop-text'
import type { BudgetPause } from '../../shared/fork-loops/loop-budget-allocation'
import type {
  IterationEvidence,
  IterationPhase,
  LoopConfig,
  NeedsYouReason,
  PauseReason
} from '../../shared/fork-loops/loop-types'
import { abortableSleep, errorMessage, nextIterationSlot } from './loop-agent-session'
import type { QueueItem, StoredLoop, LoopPatch } from './loop-database'
import { readDecisionInput, readHistory } from './loop-decision-input'
import { LoopDriverPayment } from './loop-driver-payment'
import type { IterationContext, LoopDriverDeps } from './loop-driver-types'
import { endIteration } from './loop-iteration-end'
import { openIterationPane } from './loop-iteration-pane'
import {
  deliverIterationPrompt,
  unsentOutcome,
  type IterationOutcome
} from './loop-iteration-prompt'
import { LoopObjectiveRunner, type Attempt } from './loop-objective-runner'
import { pauseNotice } from './loop-pause-notice'
import { LoopPromptHold } from './loop-prompt-hold'
import { claimQueueItem } from './loop-queue-claim'

export type * from './loop-driver-types'

const MAX_WAIT_SLICE_MS = 30_000

/**
 * Runs one loop: asks `decideNext` what to do, carries the action out against the runtime, and
 * persists each iteration's evidence. It never answers an agent prompt and never writes while the
 * user is typing or the agent is busy. Every state transition is committed and published once.
 */
export class LoopDriver {
  private running = false
  private disposed = false
  private userPaused = false
  private stopRequested: 'after-iteration' | 'now' | null = null
  private latest: IterationEvidence | null = null
  private latestDone: LoopConfig['done'] | null = null
  /** `starting` until a just-launched agent shows its composer, `used` once it took a prompt. */
  private session: 'starting' | 'unused' | 'unconfirmed' | 'used' = 'unused'
  private iteration: { n: number; startedAt: number; phase: IterationPhase } | null = null
  private runningSince: number | null = null
  private unverifiableSinceMs: number | null = null
  private readonly promptHold = new LoopPromptHold(
    () => this.enterNeedsYou('interactive-prompt'),
    () => this.leaveNeedsYou('sending')
  )
  private abort = new AbortController()
  private wake = new AbortController()
  private finished: Promise<void> = Promise.resolve()
  private reopening: Promise<void> | null = null
  private readonly objective: LoopObjectiveRunner
  private readonly payment: LoopDriverPayment

  constructor(
    private readonly loopId: string,
    private readonly deps: LoopDriverDeps
  ) {
    this.objective = new LoopObjectiveRunner(loopId, deps, this.now)
    this.payment = new LoopDriverPayment(
      loopId,
      deps,
      {
        row: () => this.row(),
        phase: () => this.iteration?.phase ?? null,
        isClockRunning: () => this.runningSince !== null,
        accrue: () => this.accrue(),
        forgetIteration: () => {
          this.iteration = null
        }
      },
      this.now
    )
  }

  current(): { n: number; startedAt: number; phase: IterationPhase } | null {
    return this.iteration
  }

  /** Epoch ms since which the loop's host could not be reached, or null while it can. */
  unverifiableSince(): number | null {
    return this.unverifiableSinceMs
  }

  isRunning(): boolean {
    return this.running
  }

  /**
   * Starts the decide-act loop if it is not already running. With `paneJustLaunched`, the first
   * prompt waits for the composer. `reviewed` is the attempt a person just approved by resuming.
   */
  start(options: { paneJustLaunched?: boolean; reviewed?: Attempt | null } = {}): void {
    if (this.running || this.disposed) {
      return
    }
    if (options.paneJustLaunched) {
      this.session = 'starting'
    }
    this.running = true
    this.runningSince = this.now()
    this.payment.begin()
    this.objective.begin(options.reviewed ?? null)
    this.finished = this.run()
      .catch((error: unknown) => this.crashLoop(error))
      .finally(() => {
        this.running = false
        this.payment.letGo()
      })
  }

  /** Clears holds and forgets the last evidence so a resumed loop is judged afresh. */
  resume(reviewed: Attempt | null = null): void {
    this.userPaused = false
    this.stopRequested = null
    this.latest = null
    this.latestDone = null
    this.start({ reviewed })
  }

  requestPause(): void {
    this.userPaused = true
    this.poke()
  }

  requestStop(mode: 'after-iteration' | 'now'): void {
    this.stopRequested = mode
    if (mode === 'now') {
      this.abort.abort()
    }
    this.poke()
  }

  /** Stops without touching loop state so the next launch reconciles the open iteration. */
  async shutdown(): Promise<void> {
    if (!this.disposed) {
      this.accrue()
      this.disposed = true
    }
    this.abort.abort()
    this.poke()
    await this.finished
  }

  /**
   * Runs a launch that replaces the loop's pane while no iteration is running, then marks that
   * pane as a fresh unused session. Returns false, without running `launch`, when an iteration or
   * another reopen is in flight, because either would launch a second agent.
   */
  async reopenPane(launch: () => Promise<void>): Promise<boolean> {
    if (this.iteration !== null || this.reopening !== null) {
      return false
    }
    const pending = launch().then(() => {
      this.session = 'starting'
      this.payment.paneReplaced()
    })
    this.reopening = pending.catch(() => undefined)
    try {
      await pending
    } finally {
      this.reopening = null
    }
    return true
  }

  whenIdle(): Promise<void> {
    return this.finished
  }

  private readonly now = (): number => this.deps.now?.() ?? Date.now()

  private poke(): void {
    this.wake.abort()
    this.wake = new AbortController()
  }

  private row(): StoredLoop {
    const row = this.deps.store.getLoop(this.loopId)
    if (!row) {
      throw new Error(`Loop ${this.loopId} not found`)
    }
    return row
  }

  private async run(): Promise<void> {
    await Promise.resolve()
    this.payment.verifyLastAttempt()
    while (!this.disposed) {
      const action = this.row().config.adaptive
        ? await this.payment
            .readLateUsage()
            .then(() => this.objective.decide(() => this.decisionInput()))
        : decideNext(this.decisionInput())
      if (this.disposed) {
        return
      }
      this.payment.decided(action)
      this.promptHold.sync(action)
      this.syncHold(action)
      switch (action.kind) {
        case 'start-iteration':
          await this.runIteration(action.freshSession, action.promptSource, false)
          break
        case 'retry-crashed':
          await this.runIteration(true, 'repeat', true)
          break
        case 'wait':
          await this.waitFor(action)
          break
        case 'observe':
          this.payment.measuring()
          await this.objective.observe(action, this.renewAbort())
          this.accrue()
          this.payment.measured(action.reason)
          break
        case 'finish-item':
          this.deps.store.setQueueItemState(this.loopId, action.queueItemId, 'done')
          this.commit({})
          break
        case 'complete':
          this.conclude('completed')
          return
        case 'pause':
          if (action.reason === 'user' && action.detail === 'stop-requested') {
            this.conclude('stopped')
          } else {
            this.pause(action.reason, action.detail)
          }
          return
      }
      const refused = this.payment.takeRefusal()
      if (refused) {
        return this.endRefused(refused)
      }
    }
  }

  private decisionInput() {
    const loop = this.row()
    return readDecisionInput({
      deps: this.deps,
      loop,
      budget: this.payment.gate(loop, this.latest),
      promptHold: this.promptHold,
      latest: this.latest,
      latestDone: this.latestDone,
      requested: { userPaused: this.userPaused, stopRequested: this.stopRequested },
      now: this.now()
    })
  }

  /** How every wait on the loop's pane ends, polls and reports. */
  private paneWatch() {
    return {
      runtime: this.deps.runtime,
      signal: this.abort.signal,
      pollMs: this.deps.pollMs,
      sleep: this.deps.sleep,
      onPhase: (phase: IterationPhase) => this.commit({}, phase),
      onHoldStart: () => this.startHold(),
      onHoldEnd: () => this.endHold()
    }
  }

  private renewAbort(): AbortSignal {
    this.abort = new AbortController()
    if (this.stopRequested === 'now' || this.disposed) {
      this.abort.abort()
    }
    return this.abort.signal
  }

  private async waitFor(action: Extract<LoopAction, { kind: 'wait' }>): Promise<void> {
    const until = typeof action.until === 'number' ? action.until : null
    this.accrue()
    if (until !== null && action.reason !== 'sampling' && this.row().nextIterationAt !== until) {
      this.commit({ nextIterationAt: until })
    }
    const ms = until === null ? (this.deps.pollMs ?? 1000) : until - this.now()
    this.payment.waiting(action.reason === 'sampling')
    await (this.deps.sleep ?? abortableSleep)(
      Math.max(0, Math.min(ms, MAX_WAIT_SLICE_MS)),
      this.wake.signal
    )
    this.payment.waited()
  }

  private syncHold(action: LoopAction): void {
    const held = action.kind === 'wait' && action.reason === 'unverifiable'
    if (held && this.unverifiableSinceMs === null) {
      this.startHold()
    } else if (!held && this.unverifiableSinceMs !== null) {
      this.endHold()
      this.commit({})
    }
  }

  private startHold(): void {
    this.accrue()
    this.runningSince = null
    this.unverifiableSinceMs = this.now()
    this.commit({}, 'waiting')
  }

  private endHold(): void {
    this.accrue()
    this.unverifiableSinceMs = null
    if (!this.disposed && this.row().state === 'running') {
      this.runningSince = this.now()
    }
  }

  private accrue(): void {
    const isPaid = this.payment.tick()
    if (this.runningSince === null) {
      return
    }
    const at = this.now()
    if (!isPaid) {
      const row = this.row()
      this.deps.store.updateLoop(this.loopId, { activeMs: row.activeMs + (at - this.runningSince) })
    }
    this.runningSince = at
  }

  /** Persists `patch`, sets or clears the live phase, and publishes exactly one change. */
  private commit(patch: LoopPatch, phase?: IterationPhase | null): StoredLoop {
    if (phase === null) {
      this.iteration = null
    } else if (phase !== undefined && this.iteration) {
      this.payment.phaseChanges(this.iteration.phase, phase)
      this.iteration = { ...this.iteration, phase }
    }
    const row = this.deps.store.updateLoop(this.loopId, patch)
    if (!this.disposed) {
      this.deps.changed(this.loopId)
    }
    return row
  }

  private pause(reason: PauseReason, detail?: string): void {
    this.accrue()
    this.runningSince = null
    this.payment.paused(reason)
    const row = this.commit(
      { state: 'paused', pauseReason: reason, pauseDetail: detail ?? null, nextIterationAt: null },
      null
    )
    const notice = pauseNotice(row, reason)
    if (notice) {
      this.deps.notify(row, notice.event, notice.detail)
    }
  }

  /** A stop the person already asked for wins over the budget's own pause. */
  private endRefused(refused: BudgetPause): void {
    if (this.stopRequested === null) {
      return this.pause(refused.reason, refused.detail)
    }
    this.conclude('stopped')
    if (refused.detail === 'turn-did-not-stop') {
      this.deps.notify(this.row(), 'cap-reached', ADAPTIVE_PAUSE_DETAIL_TEXT['turn-did-not-stop'])
    }
  }

  private conclude(state: 'completed' | 'stopped'): void {
    this.accrue()
    this.runningSince = null
    const row = this.commit(
      { state, pauseReason: null, pauseDetail: null, nextIterationAt: null },
      null
    )
    this.payment.loopEnded()
    if (state === 'completed') {
      this.deps.notify(row, 'completed')
    }
  }

  private crashLoop(error: unknown): void {
    this.payment.crashed()
    try {
      this.pause('crashed', errorMessage(error))
    } catch (persistError) {
      console.warn('[loops] driver failed and could not persist its state:', persistError)
    }
  }

  private enterNeedsYou(reason: NeedsYouReason): void {
    this.accrue()
    this.runningSince = null
    const row = this.commit({ state: 'needs-you' }, 'needs-you')
    this.deps.notify(row, 'needs-you', reason)
  }

  private leaveNeedsYou(phase: IterationPhase): void {
    this.accrue()
    this.runningSince = this.now()
    this.commit({ state: 'running' }, phase)
  }

  private async runIteration(
    freshSession: boolean,
    source: 'repeat' | { queueItemId: string },
    isRetry: boolean
  ): Promise<void> {
    const { store } = this.deps
    let loop = this.row()
    const { n, attempt, reRun } = nextIterationSlot(store, this.loopId, loop, isRetry)
    if (!this.payment.reserve(loop, { n, attempt }, isRetry, this.latest !== null)) {
      return
    }
    // claimed before the first await so a queue edit cannot land between the decision and the claim
    const item = claimQueueItem(store, this.loopId, source, isRetry || reRun)
    if (loop.config.promptSource.kind === 'queue' && item === null) {
      this.payment.letGo()
      await (this.deps.sleep ?? abortableSleep)(this.deps.pollMs ?? 1000, this.wake.signal)
      return
    }
    await this.reopening
    if (this.disposed) {
      return
    }
    loop = this.row()
    const startedAt = this.now()
    store.insertIteration(this.loopId, {
      n,
      attempt,
      promptSent: '',
      startedAt,
      queueClaim: item && queueClaimKey(item)
    })
    this.renewAbort()
    this.iteration = { n, startedAt, phase: 'sending' }
    this.accrue()
    this.commit({})
    const targets = await this.deps.targets(loop.worktreeId).catch(() => null)
    const ctx: IterationContext = {
      n,
      attempt,
      startedAt,
      loop,
      targets,
      before: null,
      usageBefore: null,
      error: null,
      objectiveStatus: [...this.objective.workerStatus(), ...this.payment.claimsRequest()]
    }

    const opened = await openIterationPane({
      ctx,
      mustReplace:
        isRetry || (freshSession && (this.session === 'used' || this.session === 'unconfirmed')),
      isStarting: this.session === 'starting',
      watch: {
        ...this.paneWatch(),
        timeoutMs: this.payment.startupTimeMs(),
        now: this.now,
        onBlocked: (reason) => this.enterNeedsYou(reason),
        onUnblocked: () => this.leaveNeedsYou('sending')
      },
      commit: (patch, phase) => this.commit(patch, phase),
      onReplaced: () => {
        this.session = 'starting'
        this.payment.paneReplaced()
      }
    })
    if (opened.kind === 'ended') {
      return this.endIteration(ctx, opened.outcome, opened.failure)
    }
    const { pane } = opened
    if (this.session === 'starting') {
      this.session = 'unused'
    }

    const freshForUsage = this.session === 'unused'
    const delivery = await deliverIterationPrompt({
      deps: this.deps,
      ctx,
      item,
      pane,
      includePreamble: this.session !== 'used',
      history: () => readHistory(this.deps, this.loopId),
      stopped: () => this.disposed,
      payment: this.payment.promptPayment(ctx),
      onSending: () => this.objective.iterationSending(ctx),
      ...this.paneWatch(),
      onNeedsYou: () => this.enterNeedsYou('interactive-prompt'),
      onResumed: (phase) => this.leaveNeedsYou(phase)
    })
    if (delivery.kind === 'refused') {
      this.objective.promptNotSent(ctx)
      return this.payment.promptRefused(delivery.pause)
    }
    if (delivery.kind !== 'sent') {
      if (delivery.kind === 'unconfirmed') {
        this.payment.promptSent()
        // the prompt may be running, so a fresh-session policy must relaunch on resume
        if (this.session !== 'used') {
          this.session = 'unconfirmed'
        }
      }
      const failure = delivery.kind === 'aborted' ? undefined : delivery.message
      return this.endIteration(ctx, unsentOutcome(delivery), failure)
    }
    this.payment.promptSent()
    this.session = 'used'
    this.commit({}, 'working')

    const settlement = await this.payment.observe({
      observer: this.deps.observer,
      pane,
      paneKey: () => this.row().paneKey ?? ctx.loop.paneKey ?? '',
      sentAt: delivery.sentAt,
      ...this.paneWatch(),
      onNeedsYou: (reason) => this.enterNeedsYou(reason),
      onResumed: () => this.leaveNeedsYou('working')
    })
    if (this.disposed) {
      return
    }
    if (freshForUsage && !ctx.usageBefore) {
      ctx.usageBefore = { providerSessionId: '', costUsd: 0, totalTokens: 0 }
    }
    await this.endIteration(ctx, settlement, undefined, pane.handle, item)
  }

  private endIteration(
    ctx: IterationContext,
    settlement: IterationOutcome,
    failure?: string,
    paneHandle?: string,
    item: QueueItem | null = null
  ): Promise<void> {
    return endIteration(
      {
        deps: this.deps,
        payment: this.payment,
        objective: this.objective,
        signal: this.abort.signal,
        disposed: () => this.disposed,
        stopsNow: () => this.stopRequested === 'now',
        now: this.now,
        row: () => this.row(),
        accrue: () => this.accrue(),
        commit: (patch, phase) => this.commit(patch, phase),
        judgeNext: (latest, done) => {
          this.latest = latest
          this.latestDone = done
        }
      },
      { ctx, settlement, failure, paneHandle, item }
    )
  }
}
