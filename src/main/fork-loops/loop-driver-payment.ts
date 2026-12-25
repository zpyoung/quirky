import type { BudgetPause } from '../../shared/fork-loops/loop-budget-allocation'
import type { LoopBudgetGate } from '../../shared/fork-loops/loop-budget-gate'
import type { LoopAction } from '../../shared/fork-loops/loop-decision'
import type {
  IterationEvidence,
  IterationPhase,
  PauseReason
} from '../../shared/fork-loops/loop-types'
import type { IterationSettlement } from './iteration-observer'
import { interruptAgentTurn, observeUntilSettled } from './loop-agent-session'
import { isSessionNewSince, workingLoop } from './loop-agent-sessions'
import { LoopAttemptSpending, type SpentOn, type TurnEnding } from './loop-attempt-spending'
import { readAttemptOrigin } from './loop-attempt-input'
import type { AttemptSlot } from './loop-budget-requests'
import type { StoredLoop } from './loop-database'
import type { IterationContext, LoopDriverDeps } from './loop-driver-types'
import type { iterationEvidenceOf } from './loop-iteration-evidence'
import type { PromptPayment } from './loop-iteration-prompt'
import {
  ATTEMPT_CLAIMS_REQUEST,
  interruptOpenIterations,
  recordAdoptedEnding,
  recordPaidEnding,
  type EndedAttempt
} from './loop-paid-iteration'
import { observeWithinLimit, stopAgentProcess, type TurnOverrun } from './loop-turn-limit'

/** What the driver shows of its clock and its running iteration. */
type PayingDriver = {
  row(): StoredLoop
  phase(): IterationPhase | null
  isClockRunning(): boolean
  accrue(): void
  /** Drops the live iteration, whose row is already closed. */
  forgetIteration(): void
}

/**
 * An adaptive loop's payment for what its driver does: the running attempt's hold on the budget,
 * where time goes, the required time limit of a turn and what gets filed about each attempt. Every
 * method does nothing for a loop that only has its caps.
 */
export class LoopDriverPayment {
  private readonly spending: LoopAttemptSpending | null
  /** What time between iterations is spent on. */
  private idleTime: SpentOn = 'call'
  /** The last paid attempt may be filed without what the loop did next. */
  private awaitsAction = false
  private refusal: BudgetPause | null = null
  private overrun: TurnOverrun | null = null
  /** The loop launched this pane and has not prompted it yet, so its session has cost nothing. */
  private isPaneUnused = false

  constructor(
    private readonly loopId: string,
    private readonly deps: LoopDriverDeps,
    private readonly driver: PayingDriver,
    private readonly now: () => number
  ) {
    this.spending = deps.ledger ? new LoopAttemptSpending(loopId, deps, deps.ledger, now) : null
  }

  /** Call on start and resume. */
  begin(): void {
    this.spending?.begin()
    this.awaitsAction = true
    this.refusal = null
  }

  async readLateUsage(): Promise<void> {
    await this.spending?.readLateUsage()
  }

  /** Judges the last attempt when the host stopped between measuring and judging it. */
  verifyLastAttempt(): void {
    this.deps.attempts?.recordVerification(this.driver.row())
  }

  /** What the next decision may start; undefined for a loop that only has its caps. */
  gate(loop: StoredLoop, latest: IterationEvidence | null): LoopBudgetGate | undefined {
    return this.paying()?.gate(loop, latest)
  }

  decided(action: LoopAction): void {
    if (
      this.awaitsAction &&
      this.paying() &&
      this.deps.attempts?.recordAction(this.loopId, action)
    ) {
      this.awaitsAction = false
    }
  }

  /** Why the budget ended the last iteration, once. */
  takeRefusal(): BudgetPause | null {
    const { refusal } = this
    this.refusal = null
    if (refusal) {
      this.deps.attempts?.recordAction(this.loopId, { kind: 'pause', ...refusal })
    }
    return refusal
  }

  paused(reason: PauseReason): void {
    this.paying()?.recordPause(reason)
  }

  loopEnded(): void {
    this.deps.ledger?.close(this.loopId)
  }

  /** Files the time that passed. False when the loop's own row counts it. */
  tick(): boolean {
    const isPaying = this.paying() !== null
    this.spending?.tick(isPaying ? this.spentOn() : 'call')
    return isPaying
  }

  phaseChanges(from: IterationPhase, to: IterationPhase): void {
    if (this.spending?.isPaying() && from !== to) {
      this.driver.accrue()
    }
  }

  waiting(isSampling: boolean): void {
    this.idleTime = isSampling ? 'shared' : 'external'
  }

  waited(): void {
    this.accrueIfPaying()
    this.idleTime = 'call'
  }

  measuring(): void {
    this.accrueIfPaying()
  }

  measured(reason: Extract<LoopAction, { kind: 'observe' }>['reason']): void {
    if (reason === 'verify' || reason === 'confirm' || reason === 'compare') {
      this.verifyLastAttempt()
    }
  }

  /** Holds the budget before anything about the attempt starts. False when it refused. */
  reserve(loop: StoredLoop, slot: AttemptSlot, isRetry: boolean, hasLatest: boolean): boolean {
    this.overrun = null
    this.refusal = this.paying()?.reserve(loop, slot, isRetry, hasLatest) ?? null
    return this.refusal === null
  }

  paneReplaced(): void {
    this.isPaneUnused = true
  }

  /** Call once a change of agent is done and the loop has the new one's pane. */
  agentReplaced(): void {
    this.spending?.sessionEnded()
    this.paneReplaced()
  }

  /** Call once a race is over: some of its workers' usage may only be complete now. */
  raceEnded(): void {
    this.spending?.sessionEnded()
  }

  /** How long a new agent may take to get ready; undefined when no required limit applies. */
  startupTimeMs(): number | undefined {
    this.accrueIfPaying()
    return this.spending?.timeBeforeInterruptMs() ?? undefined
  }

  /** The lines a paid attempt's prompt adds to the objective's. */
  claimsRequest(): string[] {
    return this.spending?.isPaying() && this.deps.attempts ? [ATTEMPT_CLAIMS_REQUEST] : []
  }

  /** Pays for the prompt right before it is written. */
  promptPayment(ctx: IterationContext): PromptPayment | undefined {
    const { spending } = this
    return spending?.isPaying()
      ? {
          dispatch: () => {
            this.driver.accrue()
            return spending.dispatch(ctx.usageBefore, this.hasUnusedPane())
          },
          notSent: () => spending.notSent()
        }
      : undefined
  }

  promptRefused(pause: BudgetPause): void {
    this.abandonIteration()
    this.refusal = pause
  }

  promptSent(): void {
    this.isPaneUnused = false
    if (this.spending?.isPaying()) {
      this.spending.followSession()
    }
  }

  /** Watches the turn, and ends it at its required time limit. */
  async observe(turn: Parameters<typeof observeUntilSettled>[0]): Promise<IterationSettlement> {
    const { runtime, inputAttribution, sleep } = this.deps
    const { settlement, overrun } = await observeWithinLimit({
      limitMs: this.spending?.activeLimitMs() ?? null,
      signal: turn.signal,
      activeMs: () => {
        this.driver.accrue()
        return this.spending?.activeMs() ?? 0
      },
      interrupt: () => interruptAgentTurn(runtime, inputAttribution, turn.pane.handle, this.now),
      stop: () => stopAgentProcess(runtime, turn.pane, sleep),
      sleep,
      observe: (signal) => observeUntilSettled({ ...turn, signal })
    })
    const isCutShort = overrun !== null && settlement.kind !== 'settled'
    if (isCutShort) {
      // an agent seen to exit is gone, whatever closing its tab reported
      this.overrun = settlement.kind === 'crashed' ? 'stopped' : overrun
      this.refusal = {
        reason: 'cap-time',
        detail: this.overrun === 'stopped' ? 'turn-stopped-at-limit' : 'turn-did-not-stop'
      }
    }
    if (this.turnEnding(settlement.kind) === 'over') {
      this.spending?.turnOver()
    }
    return isCutShort ? { kind: 'aborted' } : settlement
  }

  /** Whether the last turn used up its time and nobody saw its agent stop. */
  mayStillRun(): boolean {
    return this.overrun === 'still-running'
  }

  /** Reads what filing the attempt needs, before anything about its ending is stored. */
  async beforeEnding(
    ctx: IterationContext,
    evidence: ReturnType<typeof iterationEvidenceOf>
  ): Promise<void> {
    const { store, tools, attempts, checkpoints, agents } = this.deps
    const { paneKey, worktreeId, agent } = workingLoop(ctx.loop, agents)
    if (this.spending?.isPaying() && paneKey && ctx.usageAfter === undefined) {
      ctx.usageAfter = await tools.readUsage(paneKey, worktreeId, agent)
    }
    const { config } = this.driver.row()
    if (attempts && config.adaptive) {
      ctx.origin = await readAttemptOrigin({
        ctx,
        config,
        evidence,
        iterations: store.listIterations(this.loopId),
        attempts: attempts.recent(this.loopId),
        diffTrees: tools.diffTrees,
        checkpoints: checkpoints?.store
      })
    }
  }

  /** Stores a paid attempt's ending. Null when the loop's own row has to count it. */
  end(ended: EndedAttempt): { costUsd: number | null } | null {
    const { spending } = this
    const { ledger, attempts, store } = this.deps
    this.awaitsAction = true
    if (!ledger || !spending?.isPaying()) {
      return null
    }
    this.driver.accrue()
    const costUsd = recordPaidEnding({
      deps: { store, ledger, attempts },
      spending,
      loop: this.driver.row(),
      ended,
      turn: this.turnEnding(ended.settlement.kind)
    })
    return { costUsd }
  }

  /** Files an attempt that began before its loop had an objective, now that its row counts it. */
  adopt(ended: EndedAttempt): void {
    const { ledger, attempts, store } = this.deps
    const loop = this.driver.row()
    if (ledger && loop.config.adaptive) {
      recordAdoptedEnding({ store, ledger, attempts }, loop, ended)
    }
  }

  /**
   * Closes a paid iteration that can't go on; the next start runs the same iteration again. False
   * when nothing was held for it, which leaves its row to the caller.
   */
  abandonIteration(): boolean {
    if (!this.spending?.isPaying()) {
      return false
    }
    this.driver.accrue()
    this.spending.abandon((time) =>
      interruptOpenIterations(this.deps, this.driver.row(), this.now(), time)
    )
    this.driver.forgetIteration()
    return true
  }

  crashed(): void {
    try {
      this.abandonIteration()
    } catch (error) {
      console.warn('[loops] could not close a failed iteration; resuming does:', error)
    }
  }

  /** Leaves an open iteration to the next launch, but never a held budget. */
  letGo(): void {
    try {
      this.spending?.abandon()
    } catch (error) {
      console.warn('[loops] could not release an attempt; resuming does:', error)
    }
  }

  /** Set while the budget ledger counts this loop's time and cost, instead of the loop's own row. */
  private paying(): LoopAttemptSpending | null {
    const { spending } = this
    if (!spending || spending.isPaying()) {
      return spending
    }
    return this.driver.phase() === null && this.driver.row().config.adaptive ? spending : null
  }

  private turnEnding(settlement: EndedAttempt['settlement']['kind']): TurnEnding {
    if (this.overrun) {
      return this.overrun === 'stopped' ? 'over' : 'still-running'
    }
    return settlement === 'aborted' || settlement === 'unconfirmed' ? settlement : 'over'
  }

  private spentOn(): SpentOn {
    const phase = this.driver.phase()
    // the meter also charges a sample taken beside an open dialog, which stops the clock
    if (phase === null && this.idleTime === 'call') {
      return 'call'
    }
    if (!this.driver.isClockRunning()) {
      return 'external'
    }
    if (phase === null) {
      return this.idleTime
    }
    return phase === 'waiting' || phase === 'needs-you' ? 'external' : 'attempt'
  }

  private accrueIfPaying(): void {
    if (this.paying()) {
      this.driver.accrue()
    }
  }

  private hasUnusedPane(): boolean {
    const { agents, store } = this.deps
    const prompted = store
      .listIterations(this.loopId)
      .findLast(({ promptSent }) => promptSent !== '')
    return this.isPaneUnused || !prompted || isSessionNewSince(prompted, this.loopId, agents)
  }
}
