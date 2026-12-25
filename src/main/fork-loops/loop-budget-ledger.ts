import {
  foldBudget,
  type BudgetAmount,
  type BudgetEvent,
  type BudgetOutcome,
  type BudgetQuality,
  type BudgetState
} from '../../packages/plugin-sdk/budget-reservations'
import {
  allocateAttempt,
  LOW_VALUE_PAUSE,
  pauseForBudgetRefusal,
  type AllocationAttempt,
  type AllocationDecision,
  type BudgetPause,
  type LoopBudgetRefusal
} from '../../shared/fork-loops/loop-budget-allocation'
import {
  describeLoopLimitRelaxation,
  formatLoopLimit,
  loopLimitRelaxations
} from '../../shared/fork-loops/loop-budget-changes'
import type { LoopBudgetGate } from '../../shared/fork-loops/loop-budget-gate'
import type { LoopBudgetEventView } from '../../shared/fork-loops/loop-budget-report'
import { MICROS_PER_DOLLAR, toMicros } from '../../shared/fork-loops/loop-budget-terms'
import {
  attemptActiveMs,
  attemptCost,
  usageSources,
  type LoopAttemptCost
} from './loop-budget-accounting'
import { isUnmeasured } from './loop-budget-records'
import {
  foldAll,
  LOOP_ALLOWANCE_ID,
  recordPastSpending,
  type LoopBudgetRead,
  type LoopBudgetStore,
  type LoopBudgetTransaction
} from './loop-budget-store'
import {
  planCall,
  planWorker,
  sharedTimeOperation,
  sharedTimeOperationId,
  wasSent,
  type AttemptSlot
} from './loop-budget-requests'
import type { LoopCallRound, LoopCallUsage, LoopMeteredCall } from './loop-call-meter'
import type { LoopDatabase, StoredLoop } from './loop-database'

export type LoopWorkRequest = AttemptSlot & {
  isRetry: boolean
  /** Attempts in the current scope, reduced to what the host verified; oldest first. */
  attempts: readonly AllocationAttempt[]
  /** False once a person resumed the loop, because they have already seen that it was stuck. */
  noProgress: boolean
}

export type LoopReservation =
  | { ok: true; opId: string; activeLimitMs: number | null }
  | { ok: false; pause: BudgetPause }

export type LoopCallReservation =
  | { ok: true; opId: string; maxCostUsd: number | null }
  | { ok: false; refusal: LoopBudgetRefusal }

/** A session's running total, read again after its turn. Null is unknown. */
export type LoopSessionReader = (args: {
  sourceKey: string
  loop: StoredLoop
}) => Promise<{ costUsd: number | null; isFinal: boolean } | null>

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
    private readonly database: Pick<LoopDatabase, 'write'>,
    private readonly store: LoopBudgetStore,
    private readonly now: () => number = Date.now
  ) {}

  /** Several ledger and loop writes that must land together. */
  atomically<T>(operation: () => T): T {
    return this.database.write(operation)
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
        operation: planCall(read.state, loop, 'sample', sampling),
        now: this.now()
      })
    return {
      work: work.pause,
      sampling: sample && pauseForBudgetRefusal(sample.refusal, sample.dimension)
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

  /** Names the session an agent turn runs in, with its total from before the turn. */
  bindSession(
    loopId: string,
    opId: string,
    session: { sourceKey: string; baselineUsd: number | null }
  ): void {
    this.store.update(loopId, ({ fold }) => {
      const { sourceKey, baselineUsd } = session
      const baselineMicros = baselineUsd === null ? null : toMicros(baselineUsd)
      this.must(
        fold({ type: 'bind', opId, sourceKey, baselineMicros, baselineQuality: 'estimated' })
      )
    })
  }

  /** Ends an agent turn. Usage nobody could read leaves it uncertain, never free. */
  settleWorker(
    loopId: string,
    opId: string,
    ended: {
      /** The session's total now; null when it couldn't be read. */
      total: { sourceKey: string; costUsd: number } | null
      /** The turn is over, so the total can no longer grow because of it. */
      isFinal: boolean
      activeMs: number | null
    }
  ): void {
    this.store.update(loopId, ({ fold }) => {
      const { total, isFinal, activeMs } = ended
      if (total) {
        this.must(
          fold({
            type: 'observe',
            opId,
            sourceKey: total.sourceKey,
            cumulativeMicros: toMicros(total.costUsd),
            quality: isFinal ? 'estimated' : 'partial',
            final: isFinal
          })
        )
      }
      const quality: BudgetQuality = total ? (isFinal ? 'estimated' : 'partial') : 'unavailable'
      this.must(
        fold({
          type: 'finish',
          opId,
          quality,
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
      const operation = planCall(state, loop, round.reason, call)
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
        const isComplete = usage.quality === 'reported' || usage.quality === 'estimated'
        this.must(transaction.fold({ type: 'bind', opId, sourceKey, baselineMicros: 0 }))
        this.must(
          transaction.fold({
            type: 'observe',
            opId,
            sourceKey,
            cumulativeMicros: toMicros(usage.costUsd),
            quality: usage.quality,
            final: isComplete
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
   * Ends the allowance with the loop. Late usage can still be charged to it. A failure can't undo
   * the ending, which already keeps anything more from starting.
   */
  close(loopId: string): void {
    try {
      if (this.store.exists(loopId)) {
        this.store.update(loopId, ({ fold }) => {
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
        total: await readSession({ sourceKey: source.sourceKey, loop }).catch(() => null)
      }))
    )
    const read = totals.flatMap(({ opId, sourceKey, isMeasured, total }) =>
      total && total.costUsd !== null && (total.isFinal || !isMeasured)
        ? [{ opId, sourceKey, isMeasured, costUsd: total.costUsd, isFinal: total.isFinal }]
        : []
    )
    if (read.length === 0) {
      return false
    }
    return this.store.update(loop.id, (transaction) => {
      const before = transaction.state
      for (const { opId, sourceKey, isMeasured, costUsd, isFinal } of read) {
        const cumulativeMicros = toMicros(costUsd)
        const current = transaction.state
        const source = current.sources[sourceKey]
        const charged = current.operations[opId]?.readings[sourceKey]?.costMicros ?? 0
        // a total that never rose says the scan is behind, not that a whole turn was free
        const isStale =
          (isMeasured || charged === 0) && cumulativeMicros <= (source?.highWaterMicros ?? 0)
        if (source?.opId === opId && !isStale) {
          this.must(
            transaction.fold({
              type: 'observe',
              opId,
              sourceKey,
              cumulativeMicros,
              quality: isFinal ? 'estimated' : 'partial',
              final: isFinal
            })
          )
        }
      }
      return transaction.state !== before
    })
  }

  /**
   * Runs `apply`, which may edit the loop, and records every limit it loosened with who asked. A
   * loop that turns adaptive here opens its budget with what it had already spent.
   */
  changeLimits(
    loopId: string,
    by: LoopBudgetEventView['by'],
    readLoop: () => StoredLoop,
    apply: () => StoredLoop
  ): StoredLoop {
    return this.database.write(() => {
      const before = readLoop()
      const after = apply()
      if (!after.config.adaptive) {
        return after
      }
      if (!before.config.adaptive) {
        this.adopt(loopId)
        return after
      }
      const relaxed = loopLimitRelaxations(before.config, after.config)
      if (relaxed.length > 0) {
        this.store.update(loopId, ({ granted }) => {
          relaxed.forEach((change, index) =>
            granted(
              {
                ...change,
                grantId: `change:${after.revisions.config}:${index}`,
                allowanceId: LOOP_ALLOWANCE_ID,
                via: by
              },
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
  acceptUnmeasured(
    loopId: string,
    accepted: {
      opId: string
      assumedMicros: number | null
      assumedActiveMs: number | null
      by: LoopBudgetEventView['by']
    }
  ): 'accepted' | 'not-uncertain' | 'cost-required' | 'time-required' {
    return this.store.update(loopId, (transaction) => {
      const { opId, assumedMicros, assumedActiveMs, by } = accepted
      const record = transaction.state.operations[opId]
      if (record?.state !== 'uncertain') {
        return 'not-uncertain'
      }
      const limits = transaction.state.allowances[LOOP_ALLOWANCE_ID]?.limits
      if (
        limits?.costMicros !== undefined &&
        isUnmeasured(record, 'costMicros') &&
        assumedMicros === null
      ) {
        return 'cost-required'
      }
      if (
        limits?.activeMs !== undefined &&
        isUnmeasured(record, 'activeMs') &&
        assumedActiveMs === null
      ) {
        return 'time-required'
      }
      const accepts = transaction.state.grants.filter(
        (grant) => grant.kind === 'accept-unmeasured' && grant.opId === opId
      ).length
      const grant = {
        kind: 'accept-unmeasured' as const,
        grantId: `accept:${opId}:${accepts}`,
        allowanceId: LOOP_ALLOWANCE_ID,
        via: by,
        opId,
        assumedMicros,
        assumedActiveMs
      }
      const outcome = transaction.fold({ type: 'grant', now: this.now(), ...grant })
      if (!outcome.ok) {
        return outcome.dimension === 'activeMs' ? 'time-required' : 'cost-required'
      }
      const cost =
        assumedMicros === null
          ? 'an unknown cost'
          : `$${(assumedMicros / MICROS_PER_DOLLAR).toFixed(2)}`
      const time =
        assumedActiveMs === null ? '' : ` and ${formatLoopLimit('activeMs', assumedActiveMs)}`
      transaction.granted(grant, `accepted unmeasured usage as ${cost}${time}`, by)
      return 'accepted'
    })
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
    { attempts, noProgress, isRetry, ...slot }: LoopWorkRequest
  ): {
    pause: BudgetPause | null
    plan: ReturnType<typeof planWorker>
    decision: AllocationDecision
  } {
    const plan = planWorker(read, loop, slot, isRetry)
    const refused = plan.ok
      ? trial(read.state, { type: 'reserve', operation: plan.operation, now: this.now() })
      : plan
    const allocated = allocateAttempt({ refusal: refused?.refusal ?? null, attempts, noProgress })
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
    const added = Math.round(activeMs)
    const { loop, state } = transaction
    if (added <= 0) {
      return
    }
    const opId = sharedTimeOperationId(loop.id)
    const existing = state.operations[opId]
    const total = (existing?.activeMs ?? 0) + added
    const finish: BudgetEvent = { type: 'finish', opId, quality: 'reported', activeMs: total }
    transaction.replace(
      recordPastSpending(state, (unlimited) =>
        foldAll(
          unlimited,
          existing && wasSent(existing)
            ? [finish]
            : [
                { type: 'reserve', operation: sharedTimeOperation(loop.id), now: this.now() },
                { type: 'dispatch', opId, now: this.now() },
                finish
              ]
        )
      ),
      { opId, n: null, attempt: null, explanation: 'Watching, and launches that sent nothing.' }
    )
  }

  private must(outcome: BudgetOutcome): void {
    if (!outcome.ok) {
      throw new Error(`Loop budget refused an event: ${outcome.reason}`)
    }
  }
}
