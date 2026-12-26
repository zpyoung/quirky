import {
  foldBudget,
  isCompleteQuality,
  type BudgetAmount,
  type BudgetEvent,
  type BudgetOutcome,
  type BudgetQuality,
  type BudgetState
} from '../../packages/plugin-sdk/budget-reservations'
import { agentPlanRelaxations } from '../../shared/fork-loops/loop-agent-plan-changes'
import {
  allocateAttempt,
  LOW_VALUE_PAUSE,
  pauseForBudgetRefusal,
  type AllocationAttempt,
  type BudgetPause,
  type LoopBudgetRefusal
} from '../../shared/fork-loops/loop-budget-allocation'
import {
  describeLoopLimitRelaxation,
  loopLimitRelaxations,
  loosensSetLimit
} from '../../shared/fork-loops/loop-budget-changes'
import type { AllocationDecision, LoopBudgetGate } from '../../shared/fork-loops/loop-budget-gate'
import type { LoopBudgetEventView } from '../../shared/fork-loops/loop-budget-report'
import { MICROS_PER_DOLLAR, toMicros } from '../../shared/fork-loops/loop-budget-terms'
import {
  acceptUnmeasuredUsage,
  type AcceptedUsage,
  type UsageAcceptance
} from './loop-budget-acceptance'
import {
  attemptActiveMs,
  attemptCost,
  usageSources,
  type LoopAttemptCost
} from './loop-budget-accounting'
import { LOOP_ALLOWANCE_ID, loopBudgetTotals, type LoopBudgetRead } from './loop-budget-state'
import type { LoopBudgetStore, LoopBudgetTransaction } from './loop-budget-store'
import { planCall, planWorker, type AttemptSlot } from './loop-budget-requests'
import type { LoopCallRound, LoopCallUsage, LoopMeteredCall } from './loop-call-meter'
import type { StoredLoop } from './loop-database'
import { writeLoopRecords, type LoopRecordsDatabase } from './loop-database-write'
import {
  raceBudgetRefusal,
  reserveRaceWorkers,
  type LoopRaceRefusal,
  type LoopRaceRequest,
  type LoopRaceReservation
} from './loop-race-requests'
import { isNestedOperation, reopenNestedRun } from './loop-nested-spending'
import { recordFreshStart, recordReset, recordSharedTime } from './loop-shared-charges'
import type { ProviderSessionCost } from '../usage/provider-session-cost'

export type LoopWorkRequest = AttemptSlot & {
  isRetry: boolean
  /** Attempts in the current scope, reduced to what the host verified; oldest first. */
  attempts: readonly AllocationAttempt[]
  /** How many of them followed the last step against a stall; null counts them all. */
  attemptsInWindow?: number | null
  /** False once a person resumed the loop, because they have already seen that it was stuck. */
  noProgress: boolean
}

type LoopReservation =
  | { ok: true; opId: string; activeLimitMs: number | null }
  | { ok: false; pause: BudgetPause }

type LoopCallReservation =
  | { ok: true; opId: string; maxCostUsd: number | null }
  | { ok: false; refusal: LoopBudgetRefusal }

/** A session's running total, read again after its turn. Null is unknown. */
export type LoopSessionReader = (args: {
  opId: string
  sourceKey: string
  loop: StoredLoop
}) => Promise<(ProviderSessionCost & { isFinal: boolean }) | null>

export type LoopSessionTotal = { sourceKey: string; costUsd: number; isPartial: boolean }

const RESUMED_LOW_VALUE =
  'The last 3 measured attempts used one approach and gained nothing. Funded because the loop was resumed.'

type Refused = Extract<BudgetOutcome, { ok: false }>

/** The refusals a reservation can answer; anything else is a bug and stops the loop. */
function refusalOf({ reason, dimension }: Refused): {
  refusal: LoopBudgetRefusal
  dimension?: BudgetAmount
} {
  return { refusal: reason, ...(dimension ? { dimension } : {}) }
}

function trial(state: BudgetState, event: BudgetEvent): ReturnType<typeof refusalOf> | null {
  const { outcome } = foldBudget(state, event)
  return outcome.ok ? null : refusalOf(outcome)
}

/** A total that never rose measures nothing for the turn before, which stays unmeasured. */
function showsNoRise({ sources, operations }: BudgetState, sourceKey: string, total: number) {
  const source = sources[sourceKey]
  const reading = source && operations[source.opId]?.readings[sourceKey]
  return !!reading && !reading.costMicros && total <= (source.highWaterMicros ?? -1)
}

function describeRefusal({ reason, detail }: BudgetPause): string {
  return `refused the next attempt: ${reason}${detail ? ` (${detail})` : ''}`
}

/**
 * Pays for everything an adaptive loop starts. Each call reserves before anything is sent and
 * settles afterwards, in one immediate transaction each, so a crash or a second connection can
 * neither spend twice nor lose what was already sent.
 */
export class LoopBudgetLedger {
  constructor(
    private readonly database: LoopRecordsDatabase,
    private readonly store: LoopBudgetStore,
    private readonly now: () => number = Date.now
  ) {}

  /** Several ledger and loop writes that must land together. */
  atomically<T>(operation: () => T): T {
    return writeLoopRecords(this.database, operation)
  }

  /** What the next decision may start, without holding anything. */
  gate(
    loop: StoredLoop,
    request: LoopWorkRequest,
    sampling: LoopMeteredCall | null
  ): LoopBudgetGate {
    const read = this.store.read(loop)
    const work = this.fund(read, loop, request)
    const sample =
      sampling &&
      trial(read.state, {
        type: 'reserve',
        operation: planCall(read.state, loop, { reason: 'sample' }, sampling),
        now: this.now()
      })
    return {
      work: work.pause,
      sampling: sample && pauseForBudgetRefusal(sample.refusal, sample.dimension),
      allocation: work.decision
    }
  }

  recordRefusal(loopId: string, pause: BudgetPause): void {
    this.store.update(loopId, ({ refused }) => refused(describeRefusal(pause)))
  }

  /** Holds the next agent turn. Nothing may be launched or sent when this refuses. */
  reserveWorker(loopId: string, request: LoopWorkRequest): LoopReservation {
    return this.store.update(loopId, (transaction) => {
      const { pause, plan, decision } = this.fund(transaction, transaction.loop, request)
      if (pause || !plan?.ok) {
        const refused = pause ?? { reason: 'crashed' as const }
        transaction.refused(describeRefusal(refused))
        return { ok: false, pause: refused }
      }
      const { operation } = plan
      this.must(
        transaction.fold(
          { type: 'reserve', operation, now: this.now() },
          {
            n: request.n,
            attempt: request.attempt,
            rule: decision.rule,
            explanation: decision.explanation
          }
        )
      )
      return { ok: true, opId: operation.opId, activeLimitMs: operation.bound.activeMs }
    })
  }

  /** Why a race would not fit now, counting the check of its start; null when it fits. */
  raceRefusal(loop: StoredLoop, request: LoopRaceRequest): LoopRaceRefusal | null {
    return raceBudgetRefusal(this.store.read(loop).state, loop, request, this.now())
  }

  /** Holds every worker of a race, or none. Nothing may be created for a worker before this. */
  reserveRace(loopId: string, request: LoopRaceRequest): LoopRaceReservation {
    return this.store.update(loopId, (transaction) =>
      reserveRaceWorkers(transaction, request, this.now())
    )
  }

  /** The last check before bytes are sent; a refusal gives the hold back. */
  dispatch(loopId: string, opId: string): BudgetPause | null {
    return this.store.update(loopId, (transaction) => {
      const outcome = transaction.fold({ type: 'dispatch', opId, now: this.now() })
      if (outcome.ok) {
        return null
      }
      transaction.fold({ type: 'release', opId })
      const { refusal, dimension } = refusalOf(outcome)
      const pause = pauseForBudgetRefusal(refusal, dimension)
      transaction.refused(describeRefusal(pause))
      return pause
    })
  }

  /** Gives back a hold that provably sent nothing. The time it took still counts. */
  release(loopId: string, opId: string, activeMs: number): void {
    this.store.update(loopId, (transaction) => {
      this.must(transaction.fold({ type: 'release', opId, proof: 'not-sent' }))
      this.addSharedTime(transaction, activeMs)
    })
  }

  /** As `release`, and drops the row: an open dialog refuses a prompt every few seconds. */
  retract(loopId: string, opId: string): void {
    this.store.update(loopId, (transaction) => {
      this.must(transaction.fold({ type: 'release', opId, proof: 'not-sent' }))
      const { [opId]: _unsent, ...operations } = transaction.state.operations
      transaction.replace({ ...transaction.state, operations })
    })
  }

  /** Names the session an agent turn runs in, with its total from before the turn. */
  bindSession(
    loopId: string,
    opId: string,
    session: { sourceKey: string; baseline: ProviderSessionCost }
  ): void {
    this.store.update(loopId, ({ fold, state }) => {
      const { sourceKey, baseline } = session
      const total = baseline.costUsd === null ? null : toMicros(baseline.costUsd)
      const baselineMicros = total !== null && showsNoRise(state, sourceKey, total) ? null : total
      this.must(
        fold({
          type: 'bind',
          opId,
          sourceKey,
          baselineMicros,
          baselineQuality: baseline.isPartial ? 'partial' : 'estimated'
        })
      )
    })
  }

  /** Ends an agent turn. Usage nobody could read leaves it uncertain, never free. */
  settleWorker(
    loopId: string,
    opId: string,
    ended: {
      /** The session's total now; null when it couldn't be read. */
      total: LoopSessionTotal | null
      /** The turn is over, so the total can no longer grow because of it. */
      isFinal: boolean
      activeMs: number | null
    }
  ): void {
    this.store.update(loopId, ({ fold }) => {
      const { total, activeMs } = ended
      const isComplete = ended.isFinal && total?.isPartial === false
      const measured: BudgetQuality = isComplete ? 'estimated' : 'partial'
      if (total) {
        this.must(
          fold({
            type: 'observe',
            opId,
            sourceKey: total.sourceKey,
            cumulativeMicros: toMicros(total.costUsd),
            quality: measured,
            final: isComplete
          })
        )
      }
      this.must(
        fold({
          type: 'finish',
          opId,
          quality: total ? measured : 'unavailable',
          activeMs: activeMs === null ? null : Math.round(activeMs)
        })
      )
    })
  }

  /** What one attempt has cost so far, its own checks included. */
  attemptCost(loop: StoredLoop, slot: AttemptSlot): LoopAttemptCost {
    return attemptCost(this.store.read(loop), slot)
  }

  attemptActiveMs(loop: StoredLoop, slot: AttemptSlot): number | null {
    return attemptActiveMs(this.store.read(loop), slot)
  }

  /** Counts what an iteration spent that began before the loop had a budget. */
  adopt(loopId: string): void {
    this.store.update(loopId, () => undefined)
  }

  /** Reserves and starts a call the host makes itself. */
  startCall(round: LoopCallRound, call: LoopMeteredCall): LoopCallReservation {
    return this.store.update(round.loopId, (transaction) => {
      const { state, loop } = transaction
      const operation = planCall(state, loop, round, call)
      const verified = transaction.operations.find(({ opId }) => opId === operation.round)
      const now = this.now()
      const reserved = transaction.fold(
        { type: 'reserve', operation, now },
        { n: verified?.n ?? null, attempt: verified?.attempt ?? null }
      )
      if (!reserved.ok) {
        const { refusal } = refusalOf(reserved)
        transaction.refused(`refused a ${call.kind}: ${refusal}`)
        return { ok: false, refusal }
      }
      this.must(transaction.fold({ type: 'dispatch', opId: operation.opId, now }))
      const { costMicros } = operation.bound
      return {
        ok: true,
        opId: operation.opId,
        maxCostUsd: costMicros === null ? null : costMicros / MICROS_PER_DOLLAR
      }
    })
  }

  finishCall(
    { loopId, reason }: LoopCallRound,
    opId: string,
    { usage, elapsedMs }: { usage: LoopCallUsage | null; elapsedMs: number }
  ): void {
    const activeMs = Math.max(0, Math.round(elapsedMs))
    this.store.update(loopId, (transaction) => {
      const { request } = transaction.state.operations[opId] ?? {}
      if (reason === 'sample' && request?.metered === false) {
        // a watch samples for days, so its checks add up in one row instead of one each
        const { [opId]: _sample, ...operations } = transaction.state.operations
        transaction.replace({ ...transaction.state, operations })
        this.addSharedTime(transaction, activeMs)
        return
      }
      if (request?.metered && usage && usage.costUsd !== null) {
        const sourceKey = `call:${opId}`
        this.must(transaction.fold({ type: 'bind', opId, sourceKey, baselineMicros: 0 }))
        this.must(
          transaction.fold({
            type: 'observe',
            opId,
            sourceKey,
            cumulativeMicros: toMicros(usage.costUsd),
            quality: usage.quality,
            final: isCompleteQuality(usage.quality)
          })
        )
      }
      const quality = request?.metered ? (usage?.quality ?? 'unavailable') : 'reported'
      this.must(transaction.fold({ type: 'finish', opId, quality, activeMs }))
    })
  }

  /** Active time that belongs to no operation of its own. */
  chargeSharedTime(loopId: string, activeMs: number): void {
    if (Math.round(activeMs) > 0) {
      this.store.update(loopId, (transaction) => this.addSharedTime(transaction, activeMs))
    }
  }

  /** Counts one session that a change of agent or session ended; asked twice, it counts once. */
  chargeReset(loopId: string, changeSeq: number): void {
    this.store.update(loopId, (transaction) => recordReset(transaction, changeSeq, this.now()))
  }

  /** Counts a fresh start that was decided on after `slot`, once. */
  recordFreshStart(loopId: string, slot: AttemptSlot, explanation: string): void {
    this.store.update(loopId, (transaction) =>
      recordFreshStart(transaction, slot, explanation, this.now())
    )
  }

  /** How many sessions may still be ended early; null without a limit. */
  resetsLeft(loop: StoredLoop): number | null {
    const { used, limit } = loopBudgetTotals(this.store.read(loop).state).resets
    return limit === null ? null : Math.max(0, limit - used)
  }

  /** Waiting on a schedule, a reset or a person is shown but never charged. */
  addExternalWait(loopId: string, ms: number): void {
    if (Math.round(ms) > 0) {
      this.store.addExternalWait(loopId, ms)
    }
  }

  /** Lets go of everything held by a process that is gone, and dispatches nothing. */
  recover(loopId: string): void {
    if (this.store.holds(loopId)) {
      this.store.update(loopId, ({ fold }) => this.must(fold({ type: 'recover' })))
    }
  }

  /**
   * Ends the allowance with the loop, and what a turn that wouldn't stop still held. Late usage can
   * still be charged to it. A failure can't undo the ending, which already keeps anything more from
   * starting.
   */
  close(loopId: string): void {
    try {
      if (this.store.exists(loopId)) {
        this.store.update(loopId, ({ fold }) => {
          this.must(fold({ type: 'recover' }))
          this.must(fold({ type: 'close', allowanceId: LOOP_ALLOWANCE_ID }))
        })
      }
    } catch (error) {
      console.warn(`[loops] could not close the budget of loop ${loopId}:`, error)
    }
  }

  /**
   * Charges usage that could only be read after its turn ended. Every reading is a running total,
   * so reading one twice charges it once. Answers whether anything changed.
   */
  async readLateUsage(loop: StoredLoop, readSession: LoopSessionReader): Promise<boolean> {
    const sources = usageSources(this.store.read(loop).state)
    const totals = await Promise.all(
      sources.map(async (source) => ({
        ...source,
        total: await readSession({ ...source, loop }).catch(() => null)
      }))
    )
    const read = totals.flatMap(({ opId, sourceKey, isMeasured, total }) =>
      total &&
      total.costUsd !== null &&
      // a started agent works on after it was measured, and each rise counts at once
      (total.isFinal || !isMeasured || isNestedOperation(opId))
        ? [
            {
              opId,
              sourceKey,
              isMeasured,
              costUsd: total.costUsd,
              isComplete: total.isFinal && !total.isPartial
            }
          ]
        : []
    )
    if (read.length === 0) {
      return false
    }
    return this.store.update(loop.id, (transaction) => {
      const before = transaction.state
      for (const { opId, sourceKey, isMeasured, costUsd, isComplete } of read) {
        const cumulativeMicros = toMicros(costUsd)
        const current = transaction.state
        const source = current.sources[sourceKey]
        const charged = current.operations[opId]?.readings[sourceKey]?.costMicros ?? 0
        // a total that never rose says the scan is behind, not that a whole turn was free
        const isStale =
          (isMeasured || charged === 0 || !isComplete) &&
          cumulativeMicros <= (source?.highWaterMicros ?? 0)
        if (source?.opId === opId && !isStale) {
          this.must(
            transaction.fold({
              type: 'observe',
              opId,
              sourceKey,
              cumulativeMicros,
              quality: isComplete ? 'estimated' : 'partial',
              final: isComplete
            })
          )
          if (isMeasured && !isComplete && isNestedOperation(opId)) {
            reopenNestedRun(transaction, opId, sourceKey)
          }
        }
      }
      return transaction.state !== before
    })
  }

  /**
   * Runs `apply`, which may edit the loop, and records every limit and rule for its agents that it
   * loosened with who asked. A
   * loop that turns adaptive here opens its budget with what it had already spent. What a Standard
   * loop loosens isn't recorded until it is adaptive again, because its caps were never the budget's.
   */
  changeLimits(
    loopId: string,
    by: LoopBudgetEventView['by'],
    readLoop: () => StoredLoop,
    apply: () => StoredLoop
  ): StoredLoop {
    return writeLoopRecords(this.database, () => {
      const before = readLoop()
      const after = apply()
      const wasAdaptive = before.config.adaptive !== undefined
      const isAdaptive = after.config.adaptive !== undefined
      if (!isAdaptive && !(wasAdaptive && this.store.exists(loopId))) {
        return after
      }
      const planChanges = agentPlanRelaxations(before.config.agents, after.config.agents)
      if (
        !wasAdaptive ||
        !isAdaptive ||
        planChanges.length > 0 ||
        loopLimitRelaxations(before.config, after.config).length > 0
      ) {
        this.store.update(loopId, ({ granted, limitsWhenLeft, leave }) => {
          const from = wasAdaptive ? before.config : limitsWhenLeft
          const { caps, budget } = after.config
          leave(isAdaptive ? undefined : { caps, budget })
          planChanges.forEach((change) => granted(null, change, by))
          const relaxed = from ? loopLimitRelaxations(from, after.config) : []
          relaxed.forEach((change, index) =>
            granted(
              from && loosensSetLimit(from, change)
                ? {
                    ...change,
                    grantId: `change:${after.revisions.config}:${index}`,
                    allowanceId: LOOP_ALLOWANCE_ID,
                    via: by
                  }
                : null,
              describeLoopLimitRelaxation(change),
              by
            )
          )
        })
      }
      return after
    })
  }

  /** Lets work continue after usage nobody measured. The amount counts; no limit moves. */
  acceptUnmeasured(loopId: string, accepted: AcceptedUsage): UsageAcceptance {
    return this.store.update(loopId, (transaction) =>
      acceptUnmeasuredUsage(transaction, accepted, this.now())
    )
  }

  read(loop: StoredLoop): LoopBudgetRead {
    return this.store.read(loop)
  }

  events(loopId: string): LoopBudgetEventView[] {
    return this.store.events(loopId)
  }

  private fund(
    read: Pick<LoopBudgetRead, 'state' | 'operations'>,
    loop: StoredLoop,
    { attempts, attemptsInWindow, noProgress, isRetry, ...slot }: LoopWorkRequest
  ): {
    pause: BudgetPause | null
    plan: ReturnType<typeof planWorker>
    decision: AllocationDecision
  } {
    const plan = planWorker(read, loop, slot, isRetry)
    const refused = plan.ok
      ? trial(read.state, { type: 'reserve', operation: plan.operation, now: this.now() })
      : plan
    const allocated = allocateAttempt({
      refusal: refused?.refusal ?? null,
      attempts,
      attemptsInWindow,
      noProgress
    })
    const decision =
      allocated.rule === 'B6' && allocated.granted && loop.config.noProgress
        ? { ...allocated, explanation: RESUMED_LOW_VALUE }
        : allocated
    if (refused) {
      return { pause: pauseForBudgetRefusal(refused.refusal, refused.dimension), plan, decision }
    }
    return { pause: decision.granted ? null : LOW_VALUE_PAUSE, plan, decision }
  }

  private addSharedTime(transaction: LoopBudgetTransaction, activeMs: number): void {
    recordSharedTime(transaction, activeMs, this.now())
  }

  private must(outcome: BudgetOutcome): void {
    if (!outcome.ok) {
      throw new Error(`Loop budget refused an event: ${outcome.reason}`)
    }
  }
}
