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
import { abortableSleep, errorMessage } from './loop-agent-session'
import type { StoredLoop, LoopPatch } from './loop-database'
import { readDecisionInput } from './loop-decision-input'
import { LoopDriverPayment } from './loop-driver-payment'
import type { LoopDriverDeps } from './loop-driver-types'
import { LAUNCHED_SESSION, type HandoffHeld, type LoopSessionUse } from './loop-iteration-handoff'
import { runIteration, type IterationRequest } from './loop-iteration-run'
import { LoopObjectiveRunner, type Attempt } from './loop-objective-runner'
import { pauseNotice } from './loop-pause-notice'
import { LoopPromptHold } from './loop-prompt-hold'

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
  private readonly session: LoopSessionUse = {
    starting: false,
    used: false,
    preambleSent: false,
    untouched: false,
    settledHere: null
  }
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
      this.session.starting = true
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
    // the workspace was unwatched while the loop was paused
    this.session.settledHere = null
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
      Object.assign(this.session, LAUNCHED_SESSION)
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
        case 'retry-crashed': {
          const held = await this.runIteration({
            freshSession: action.freshSession,
            source: action.kind === 'start-iteration' ? action.promptSource : 'repeat',
            isRetry: action.kind === 'retry-crashed'
          })
          // a stop that came in meanwhile is decided on instead
          if (held && !this.disposed && this.stopRequested === null) {
            this.pause('handoff', held.held)
            return
          }
          break
        }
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

  private runIteration(request: IterationRequest): Promise<void | HandoffHeld> {
    return runIteration(
      {
        loopId: this.loopId,
        deps: this.deps,
        payment: this.payment,
        hasLatest: () => this.latest !== null,
        objective: this.objective,
        session: this.session,
        disposed: () => this.disposed,
        stopsNow: () => this.stopRequested === 'now',
        now: this.now,
        row: () => this.row(),
        accrue: () => this.accrue(),
        commit: (patch, phase) => this.commit(patch, phase),
        reopened: async () => {
          await this.reopening
        },
        idle: () => (this.deps.sleep ?? abortableSleep)(this.deps.pollMs ?? 1000, this.wake.signal),
        begin: (iteration) => {
          const signal = this.renewAbort()
          this.iteration = { ...iteration, phase: 'sending' }
          this.accrue()
          this.commit({})
          return signal
        },
        startHold: () => this.startHold(),
        endHold: () => this.endHold(),
        enterNeedsYou: (reason) => this.enterNeedsYou(reason),
        leaveNeedsYou: (phase) => this.leaveNeedsYou(phase),
        judgeNext: (latest, done) => {
          this.latest = latest
          this.latestDone = done
        }
      },
      request
    )
  }
}
