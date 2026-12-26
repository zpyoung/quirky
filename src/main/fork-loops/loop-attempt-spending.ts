import type { BudgetPause } from '../../shared/fork-loops/loop-budget-allocation'
import type { LoopBudgetGate } from '../../shared/fork-loops/loop-budget-gate'
import { LOOP_INTERRUPT_GRACE_MS } from '../../shared/fork-loops/loop-budget-terms'
import type {
  IterationEvidence,
  PauseReason,
  UsageTotals
} from '../../shared/fork-loops/loop-types'
import type { TuiAgent } from '../../shared/tui-agent'
import { nextIterationSlot } from './loop-agent-session'
import { workingLoop } from './loop-agent-sessions'
import type { AttemptSlot } from './loop-budget-requests'
import type {
  LoopBudgetLedger,
  LoopSessionReader,
  LoopSessionTotal,
  LoopWorkRequest
} from './loop-budget-ledger'
import type { StoredLoop } from './loop-database'
import type { LoopDriverDeps } from './loop-driver-types'
import { readAgentActivity } from './loop-pane-activity'
import { isNestedOperation } from './loop-nested-spending'
import { raceIdOf } from './loop-race-requests'
import { sessionCostOf } from './loop-usage'
import type { ProviderSessionCost } from '../usage/provider-session-cost'

const SESSION_POLL_MS = 1000

/** Where a stretch of time goes. `call` is dropped, because the meter charges each call itself. */
export type SpentOn = 'attempt' | 'shared' | 'external' | 'call'

type OpenAttempt = {
  request: LoopWorkRequest
  opId: string
  state: 'held' | 'sent' | 'released'
  activeLimitMs: number | null
  activeMs: number
  externalWaitMs: number
  isFreshPane: boolean
  isTurnOver: boolean
  usageBefore: UsageTotals | null
  /** What each session this turn has used cost before it, by source key. */
  sessions: Map<string, ProviderSessionCost>
  sessionTimer: ReturnType<typeof setInterval> | null
}

/**
 * How sure the host is that a turn ended. Only `over` can't spend any more. Nobody saw how long an
 * `unconfirmed` or `still-running` one ran, and the second may be running now, so it keeps its hold.
 */
export type TurnEnding = 'over' | 'aborted' | 'unconfirmed' | 'still-running'

export type AttemptTime = { activeMs: number | null; externalWaitMs: number }

/** How the ledger names a session, for each agent of the loop and for a race worker alike. */
export function sourceKeyOf(agent: TuiAgent, sessionId: string): string {
  return `${agent}:${sessionId}`
}

/** Reads a session's total by its source key, also once the loop has stopped using it. */
export function sessionReaderOf(
  deps: Pick<LoopDriverDeps, 'tools' | 'runtime' | 'inputAttribution' | 'agents' | 'raceWorker'>
): LoopSessionReader {
  return async ({ opId, sourceKey, loop }) => {
    if (isNestedOperation(opId)) {
      // whoever follows the agents it started reads those
      return null
    }
    // a race worker ran elsewhere, so the loop's own agents and pane say nothing about it
    const worker = raceIdOf(opId) === null ? undefined : (deps.raceWorker?.(opId) ?? null)
    if (worker === null) {
      return null
    }
    const acting = workingLoop(loop, deps.agents).agent
    const ran = worker
      ? [worker.agent]
      : [acting, ...(deps.agents?.sessions(loop.id).map(({ binding }) => binding.agent) ?? [])]
    const agent = ran.find((candidate) => sourceKey.startsWith(sourceKeyOf(candidate, '')))
    if (agent === undefined || !deps.tools.readSessionUsage) {
      return null
    }
    const totals = await deps.tools.readSessionUsage(
      sourceKey.slice(sourceKeyOf(agent, '').length),
      (worker ?? loop).worktreeId,
      agent
    )
    // a replaced agent was seen to end, and a dialog in the pane holds a turn that is not over
    const isFinal = worker
      ? worker.isOver
      : agent !== acting || readAgentActivity(deps, loop.paneKey) === 'idle'
    return totals && { ...sessionCostOf(totals), isFinal }
  }
}

/**
 * One driver's side of the budget ledger: holds the running attempt's reservation, sorts elapsed
 * time into what is charged and what only passes, and ties the agent's session to its attempt.
 */
export class LoopAttemptSpending {
  private current: OpenAttempt | null = null
  private since = 0
  private isUsageDue = false
  private lastGate: LoopBudgetGate | null = null

  constructor(
    private readonly loopId: string,
    private readonly deps: LoopDriverDeps,
    private readonly ledger: LoopBudgetLedger,
    private readonly now: () => number
  ) {}

  /** Call on start and resume. */
  begin(): void {
    this.forget()
    this.since = this.now()
    this.isUsageDue = true
  }

  isPaying(): boolean {
    return this.current !== null
  }

  /** What the next decision may start. */
  gate(loop: StoredLoop, latest: IterationEvidence | null): LoopBudgetGate {
    const isRetry = latest?.endReason === 'crashed'
    const { objective } = loop.config.adaptive ?? {}
    this.lastGate = this.ledger.gate(
      loop,
      this.request(
        loop,
        nextIterationSlot(this.deps.store, this.loopId, loop, isRetry),
        isRetry,
        latest !== null
      ),
      objective?.kind === 'maintain'
        ? {
            kind: 'check',
            signalId: 'metric',
            timeoutMs: objective.metric.timeoutSeconds * 1000
          }
        : null
    )
    return this.lastGate
  }

  /** Files a refusal once it pauses the loop; the same answer is asked for many times before. */
  recordPause(reason: PauseReason): void {
    const { work, sampling } = this.lastGate ?? {}
    const refused = [work, sampling].find((pause) => pause?.reason === reason)
    if (refused) {
      this.ledger.recordRefusal(this.loopId, refused)
    }
  }

  /** Call once another session of the loop is over: what it used may only be complete now. */
  sessionEnded(): void {
    this.isUsageDue = true
  }

  /** Reads usage that wasn't there when its turn ended, once after each change. */
  async readLateUsage(): Promise<void> {
    await this.deps.nestedWork?.refresh(this.loopId)
    const loop = this.isUsageDue ? this.deps.store.getLoop(this.loopId) : null
    // a total read while the agent works can't settle its turn
    if (loop && readAgentActivity(this.deps, loop.paneKey) === 'idle') {
      this.isUsageDue = false
      await this.ledger.readLateUsage(loop, sessionReaderOf(this.deps))
    }
  }

  /** Holds the budget for an attempt before anything about it starts. */
  reserve(
    loop: StoredLoop,
    slot: AttemptSlot,
    isRetry: boolean,
    hasLatest: boolean
  ): BudgetPause | null {
    const request = this.request(loop, slot, isRetry, hasLatest)
    const reserved = this.ledger.reserveWorker(this.loopId, request)
    if (!reserved.ok) {
      return reserved.pause
    }
    this.current = {
      request,
      opId: reserved.opId,
      state: 'held',
      activeLimitMs: reserved.activeLimitMs,
      activeMs: 0,
      externalWaitMs: 0,
      isFreshPane: false,
      isTurnOver: false,
      usageBefore: null,
      sessions: new Map(),
      sessionTimer: null
    }
    return null
  }

  /** The last check before the prompt is written; a refusal means nothing may be sent. */
  dispatch(usageBefore: UsageTotals | null, isFreshPane: boolean): BudgetPause | null {
    const attempt = this.open()
    attempt.usageBefore = usageBefore
    attempt.isFreshPane = isFreshPane
    if (attempt.state === 'released') {
      const again = this.ledger.reserveWorker(this.loopId, attempt.request)
      if (!again.ok) {
        return again.pause
      }
      attempt.opId = again.opId
      attempt.activeLimitMs = again.activeLimitMs
      attempt.state = 'held'
    }
    if (this.timeBeforeInterruptMs() === 0) {
      this.notSent()
      return { reason: 'cap-time' }
    }
    const refused = this.ledger.dispatch(this.loopId, attempt.opId)
    attempt.state = refused ? 'released' : 'sent'
    return refused
  }

  /** The write provably never happened, so the next try holds the budget again. */
  notSent(): void {
    const attempt = this.open()
    this.ledger.retract(this.loopId, attempt.opId)
    attempt.state = 'released'
  }

  /** The running turn's required time limit, or null when none has to hold while it runs. */
  activeLimitMs(): number | null {
    return this.current?.activeLimitMs ?? null
  }

  /** How long the attempt can go on before its required limit interrupts it. */
  timeBeforeInterruptMs(): number | null {
    const limitMs = this.activeLimitMs()
    return limitMs === null
      ? null
      : Math.max(0, limitMs - LOOP_INTERRUPT_GRACE_MS - this.activeMs())
  }

  activeMs(): number {
    return this.current?.activeMs ?? 0
  }

  /**
   * Ties the turn to its session as soon as the session is known, so usage can be charged even if
   * the pane or this process is gone before the turn ends.
   */
  followSession(): void {
    const attempt = this.open()
    const { readSession } = this.deps.tools
    if (!readSession) {
      return
    }
    const bind = (): void => {
      const loop = this.deps.store.getLoop(this.loopId)
      const sessionId =
        loop?.paneKey &&
        readSession(loop.paneKey, loop.worktreeId, workingLoop(loop, this.deps.agents).agent)
      if (loop && sessionId && this.current === attempt) {
        this.bindSession(loop, attempt, sessionId)
      }
    }
    bind()
    attempt.sessionTimer = setInterval(() => {
      try {
        bind()
      } catch (error) {
        console.warn('[loops] could not tie a session to its attempt:', error)
      }
    }, SESSION_POLL_MS)
    attempt.sessionTimer.unref()
  }

  tick(on: SpentOn): void {
    const at = this.now()
    const elapsed = Math.max(0, at - this.since)
    this.since = at
    if (elapsed === 0) {
      return
    }
    if (on === 'external') {
      if (this.current) {
        this.current.externalWaitMs += elapsed
      }
      this.ledger.addExternalWait(this.loopId, elapsed)
    } else if (on === 'attempt' && this.current) {
      this.current.activeMs += elapsed
    } else if (on === 'shared') {
      this.ledger.chargeSharedTime(this.loopId, elapsed)
    }
  }

  /** Ends the attempt with what its session has used, in one transaction with `file`. */
  end<T>(
    loop: StoredLoop,
    { usage, turn }: { usage: UsageTotals | null; turn: TurnEnding },
    file: (time: AttemptTime) => T
  ): T {
    const attempt = this.open()
    const isSent = attempt.state === 'sent'
    // tied before the transaction, so a rollback still knows which session to read later
    const total = isSent && usage ? this.riseOf(loop, attempt, usage) : null
    const filed = this.close(
      attempt,
      turn === 'still-running'
        ? 'held'
        : {
            total,
            isFinal: turn === 'over',
            activeMs: turn === 'unconfirmed' ? null : attempt.activeMs
          },
      file
    )
    this.isUsageDue = isSent
    return filed
  }

  /** The host saw the turn end, so its time is known even if its ending is never stored. */
  turnOver(): void {
    if (this.current) {
      this.current.isTurnOver = true
    }
  }

  /** The driver is going away mid-attempt: what was sent stays open to a later reading. */
  abandon(file: (time: AttemptTime) => void = () => undefined): void {
    const attempt = this.current
    if (attempt) {
      // an agent works on without Quirky, so a turn nobody saw end keeps its whole required time held
      const mayRunOn = !attempt.isTurnOver && attempt.activeLimitMs !== null
      const activeMs = mayRunOn ? null : attempt.activeMs
      this.close(attempt, { total: null, isFinal: false, activeMs }, file)
    }
  }

  /** Keeps the attempt until its ending is stored, so a failed write can be tried again. */
  private close<T>(
    attempt: OpenAttempt,
    ended: Parameters<LoopBudgetLedger['settleWorker']>[2] | 'held',
    file: (time: AttemptTime) => T
  ): T {
    const { opId, state, activeMs, externalWaitMs } = attempt
    const filed = this.ledger.atomically(() => {
      if (state === 'sent') {
        if (ended !== 'held') {
          this.ledger.settleWorker(this.loopId, opId, ended)
        }
      } else if (state === 'held') {
        this.ledger.release(this.loopId, opId, activeMs)
      } else {
        this.ledger.chargeSharedTime(this.loopId, activeMs)
      }
      const isUnknown = state === 'sent' && (ended === 'held' || ended.activeMs === null)
      return file({ activeMs: isUnknown ? null : activeMs, externalWaitMs })
    })
    this.forget()
    return filed
  }

  private forget(): void {
    if (this.current?.sessionTimer) {
      clearInterval(this.current.sessionTimer)
    }
    this.current = null
  }

  private open(): OpenAttempt {
    if (!this.current) {
      throw new Error('No attempt holds the loop budget')
    }
    return this.current
  }

  private request(
    loop: StoredLoop,
    slot: AttemptSlot,
    isRetry: boolean,
    hasLatest: boolean
  ): LoopWorkRequest {
    const { attempts, agentServices } = this.deps
    const start = agentServices?.standings.stallWindowStart(loop) ?? null
    return {
      n: slot.n,
      attempt: slot.attempt,
      isRetry,
      attempts: attempts?.allocationAttempts(loop) ?? [],
      attemptsInWindow:
        start === null ? null : (attempts?.allocationAttemptsAfter(loop, start) ?? null),
      noProgress: loop.config.noProgress && hasLatest
    }
  }

  private bindSession(loop: StoredLoop, attempt: OpenAttempt, sessionId: string): void {
    const sourceKey = sourceKeyOf(workingLoop(loop, this.deps.agents).agent, sessionId)
    if (attempt.sessions.has(sourceKey)) {
      return
    }
    const { usageBefore, isFreshPane } = attempt
    const baseline =
      isFreshPane && attempt.sessions.size === 0
        ? { costUsd: 0, isPartial: false }
        : usageBefore?.providerSessionId === sessionId
          ? sessionCostOf(usageBefore)
          : { costUsd: null, isPartial: true }
    this.ledger.bindSession(this.loopId, attempt.opId, { sourceKey, baseline })
    attempt.sessions.set(sourceKey, baseline)
  }

  /** The session's new total, or null when it shows no rise: a turn is never free. */
  private riseOf(
    loop: StoredLoop,
    attempt: OpenAttempt,
    usage: UsageTotals
  ): LoopSessionTotal | null {
    this.bindSession(loop, attempt, usage.providerSessionId)
    const sourceKey = sourceKeyOf(
      workingLoop(loop, this.deps.agents).agent,
      usage.providerSessionId
    )
    const baseline = attempt.sessions.get(sourceKey)?.costUsd ?? null
    const { costUsd, isPartial } = sessionCostOf(usage)
    return costUsd === null || (baseline !== null && costUsd <= baseline)
      ? null
      : { sourceKey, costUsd, isPartial }
  }
}
