import { shownPauseDetail } from '../../shared/fork-loops/adaptive-iteration-detail'
import type { BudgetPause } from '../../shared/fork-loops/loop-budget-allocation'
import { decideNext, type LoopAction } from '../../shared/fork-loops/loop-decision'
import type {
  IterationEvidence,
  IterationPhase,
  LoopConfig,
  NeedsYouReason,
  PauseReason
} from '../../shared/fork-loops/loop-types'
import { abortableSleep, errorMessage } from './loop-agent-session'
import { LoopAttemptSpending, type SpentOn } from './loop-attempt-spending'
import type { StoredLoop, LoopPatch } from './loop-database'
import { readDecisionInput } from './loop-decision-input'
import type { LoopDriverDeps } from './loop-driver-types'
import { LoopIterationRunner, type LoopIterationHost } from './loop-iteration-runner'
import { LoopObjectiveRunner } from './loop-objective-runner'
import { interruptOpenIterations } from './loop-paid-iteration'

export type {
  LoopDriverDeps,
  LoopDriverRuntime,
  LoopEvidenceTools,
  LoopTargets
} from './loop-driver-types'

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
  private iteration: { n: number; startedAt: number; phase: IterationPhase } | null = null
  private runningSince: number | null = null
  private unverifiableSinceMs: number | null = null
  private abort = new AbortController()
  private wake = new AbortController()
  private finished: Promise<void> = Promise.resolve()
  private reopening: Promise<void> | null = null
  private readonly objective: LoopObjectiveRunner
  private readonly spending: LoopAttemptSpending | null
  /** What time between iterations is spent on. */
  private idleTime: SpentOn = 'call'
  /** The last paid attempt may be filed without what the loop did next. */
  private awaitsAction = false
  private readonly iterations: LoopIterationRunner

  constructor(
    private readonly loopId: string,
    private readonly deps: LoopDriverDeps
  ) {
    this.objective = new LoopObjectiveRunner(loopId, deps, this.now)
    this.spending = deps.ledger
      ? new LoopAttemptSpending(loopId, deps, deps.ledger, this.now)
      : null
    this.iterations = new LoopIterationRunner(
      loopId,
      deps,
      this.iterationHost(),
      this.objective,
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

  /** Starts the decide-act loop if it is not already running. */
  start(): void {
    if (this.running || this.disposed) {
      return
    }
    this.running = true
    this.runningSince = this.now()
    this.spending?.begin()
    this.awaitsAction = true
    this.objective.begin()
    this.finished = this.run()
      .catch((error: unknown) => this.crashLoop(error))
      .finally(() => {
        this.running = false
        this.letGoOfAttempt()
      })
  }

  /** Clears holds and forgets the last evidence so a resumed loop is judged afresh. */
  resume(): void {
    this.userPaused = false
    this.stopRequested = null
    this.latest = null
    this.latestDone = null
    this.start()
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
      this.iterations.paneReplaced()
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

  private iterationHost(): LoopIterationHost {
    return {
      row: () => this.row(),
      commit: (patch, phase) => this.commit(patch, phase),
      accrue: () => this.accrue(),
      begin: (n, startedAt) => {
        this.renewAbort()
        this.iteration = { n, startedAt, phase: 'sending' }
        this.accrue()
        this.commit({})
      },
      paneWatch: () => this.paneWatch(),
      wakeSignal: () => this.wake.signal,
      paneReopened: () => this.reopening,
      enterNeedsYou: (reason) => this.enterNeedsYou(reason),
      leaveNeedsYou: (phase) => this.leaveNeedsYou(phase),
      isDisposed: () => this.disposed,
      isStoppingNow: () => this.stopRequested === 'now',
      hasLatest: () => this.latest !== null,
      setLatest: (latest, { loop }) => {
        this.latest = latest
        this.latestDone = loop.config.done
        this.awaitsAction ||= latest !== null
      },
      paying: () => this.paying(),
      abandonIteration: () => this.abandonIteration()
    }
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
    while (!this.disposed) {
      const action = this.row().config.adaptive
        ? await this.decideAdaptive()
        : decideNext(this.decisionInput())
      if (this.disposed) {
        return
      }
      this.recordFollowUp(action)
      this.syncHold(action)
      let refused: BudgetPause | null = null
      switch (action.kind) {
        case 'start-iteration':
          refused = await this.iterations.run(action.freshSession, action.promptSource, false)
          break
        case 'retry-crashed':
          refused = await this.iterations.run(true, 'repeat', true)
          break
        case 'wait':
          await this.waitFor(action)
          break
        case 'observe':
          this.accrueIfPaying()
          await this.objective.observe(action, this.renewAbort())
          this.accrue()
          if (action.reason === 'verify' || action.reason === 'confirm') {
            this.deps.attempts?.recordVerification(this.row())
          }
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
      if (refused) {
        this.deps.attempts?.recordAction(this.loopId, { kind: 'pause', ...refused })
        this.pause(refused.reason, refused.detail)
        return
      }
    }
  }

  private async decideAdaptive(): Promise<LoopAction> {
    await this.spending?.readLateUsage()
    return this.objective.decide(() => this.decisionInput())
  }

  private recordFollowUp(action: LoopAction): void {
    if (
      this.awaitsAction &&
      this.paying() &&
      this.deps.attempts?.recordAction(this.loopId, action)
    ) {
      this.awaitsAction = false
    }
  }

  /** Set while the budget ledger counts this loop's time and cost, instead of the loop's own row. */
  private paying(): LoopAttemptSpending | null {
    const { spending } = this
    if (!spending || spending.isPaying()) {
      return spending
    }
    return this.iteration === null && this.row().config.adaptive ? spending : null
  }

  private decisionInput() {
    const loop = this.row()
    const budget = this.paying()?.gate(loop, this.latest)
    return readDecisionInput({
      deps: this.deps,
      loop,
      ...(budget ? { budget } : {}),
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
    if (this.stopRequested === 'now') {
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
    this.idleTime = action.reason === 'sampling' ? 'shared' : 'external'
    await (this.deps.sleep ?? abortableSleep)(
      Math.max(0, Math.min(ms, MAX_WAIT_SLICE_MS)),
      this.wake.signal
    )
    this.accrueIfPaying()
    this.idleTime = 'call'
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

  private spentOn(): SpentOn {
    if (this.runningSince === null) {
      return 'external'
    }
    if (!this.iteration) {
      return this.idleTime
    }
    const { phase } = this.iteration
    return phase === 'waiting' || phase === 'needs-you' ? 'external' : 'attempt'
  }

  private accrueIfPaying(): void {
    if (this.paying()) {
      this.accrue()
    }
  }

  private accrue(): void {
    const paying = this.paying()
    this.spending?.tick(paying ? this.spentOn() : 'call')
    if (this.runningSince === null) {
      return
    }
    const at = this.now()
    if (paying) {
      this.runningSince = at
      return
    }
    const row = this.row()
    this.deps.store.updateLoop(this.loopId, { activeMs: row.activeMs + (at - this.runningSince) })
    this.runningSince = at
  }

  /** Persists `patch`, sets or clears the live phase, and publishes exactly one change. */
  private commit(patch: LoopPatch, phase?: IterationPhase | null): StoredLoop {
    if (phase === null) {
      this.iteration = null
    } else if (phase !== undefined && this.iteration) {
      if (this.spending?.isPaying() && phase !== this.iteration.phase) {
        this.accrue()
      }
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
    this.paying()?.recordPause(reason)
    const row = this.commit(
      { state: 'paused', pauseReason: reason, pauseDetail: detail ?? null, nextIterationAt: null },
      null
    )
    if (reason.startsWith('cap-')) {
      this.deps.notify(row, 'cap-reached', reason)
    } else if (reason !== 'user' && reason !== 'interrupted-by-restart') {
      const shown = shownPauseDetail(row)
      this.deps.notify(row, 'paused', shown ? `${reason}: ${shown}` : reason)
    }
  }

  private conclude(state: 'completed' | 'stopped'): void {
    this.accrue()
    this.runningSince = null
    const row = this.commit(
      { state, pauseReason: null, pauseDetail: null, nextIterationAt: null },
      null
    )
    this.deps.ledger?.close(this.loopId)
    if (state === 'completed') {
      this.deps.notify(row, 'completed')
    }
  }

  private crashLoop(error: unknown): void {
    try {
      this.abandonIteration()
    } catch (abandonError) {
      console.warn('[loops] could not close a failed iteration; resuming does:', abandonError)
    }
    try {
      this.pause('crashed', errorMessage(error))
    } catch (persistError) {
      console.warn('[loops] driver failed and could not persist its state:', persistError)
    }
  }

  /** Closes a paid iteration that can't go on; the next start runs the same iteration again. */
  private abandonIteration(): void {
    if (!this.spending?.isPaying()) {
      return
    }
    this.accrue()
    this.spending.abandon((time) =>
      interruptOpenIterations(this.deps, this.row(), this.now(), time)
    )
    this.iteration = null
  }

  /** Leaves the open iteration to the next launch, but never a held budget. */
  private letGoOfAttempt(): void {
    try {
      this.spending?.abandon()
    } catch (error) {
      console.warn('[loops] could not release an attempt; resuming does:', error)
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
}
