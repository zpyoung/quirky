import {
  summarizeBudget,
  type BudgetQuality,
  type BudgetRecord,
  type BudgetState
} from '../../packages/plugin-sdk/budget-reservations'
import {
  LOOP_UNMEASURED_LIMIT,
  type LoopBudgetAmount,
  type LoopBudgetEventView,
  type LoopBudgetOperationView,
  type LoopBudgetReport,
  type LoopBudgetSummary
} from '../../shared/fork-loops/loop-budget-report'
import { MICROS_PER_DOLLAR } from '../../shared/fork-loops/loop-budget-terms'
import type { StoredLoop } from './loop-database'
import { isFree, isUnmeasured } from './loop-budget-records'
import {
  holdsRequiredTime,
  lastSentWorkers,
  wasSent,
  type AttemptSlot
} from './loop-budget-requests'
import { LOOP_ALLOWANCE_ID, type LoopBudgetRead } from './loop-budget-state'
import { isNestedOperation } from './loop-nested-spending'
import { raceOperationPrefix } from './loop-race-requests'

const OPERATIONS_REPORTED = 100
const CALL_SOURCE = 'call:'

export type LoopAttemptCost = {
  micros: number | null
  quality: BudgetQuality
  operationIds: string[]
}

function totalsOf(state: BudgetState, records: readonly BudgetRecord[]) {
  return summarizeBudget(
    {
      ...state,
      operations: Object.fromEntries(records.map((record) => [record.request.opId, record]))
    },
    LOOP_ALLOWANCE_ID
  )
}

function costOf(state: BudgetState, records: readonly BudgetRecord[]): LoopAttemptCost {
  const totals = totalsOf(state, records)
  const operationIds = records.map(({ request }) => request.opId)
  if (records.every(isFree)) {
    return { micros: 0, quality: 'reported', operationIds }
  }
  const { spentMicros = null, quality = 'unavailable' } = totals ?? {}
  return spentMicros === null || quality === 'none' || quality === 'unavailable'
    ? { micros: null, quality: 'unavailable', operationIds }
    : { micros: spentMicros, quality, operationIds }
}

export function attemptCost(
  { state, operations }: Pick<LoopBudgetRead, 'state' | 'operations'>,
  { n, attempt }: AttemptSlot
): LoopAttemptCost {
  const records = operations.flatMap((operation) => {
    const record = state.operations[operation.opId]
    return operation.n === n && operation.attempt === attempt && record && wasSent(record)
      ? [record]
      : []
  })
  return costOf(state, records)
}

/** The part of `attemptCost` that someone typed in for work nobody measured. */
export function assumedMicrosOf(state: BudgetState, operationIds: readonly string[]): number {
  const records = operationIds.flatMap((opId) => state.operations[opId] ?? [])
  return totalsOf(state, records)?.assumedMicros ?? 0
}

/**
 * What a race's workers and every check of its results came to. A critic only sees a result that the
 * loop took over, so leave its reviews out to compare one race with another.
 */
export function raceSpending(
  state: BudgetState,
  race: { loopId: string; id: string },
  { hasReviews = true }: { hasReviews?: boolean } = {}
): LoopAttemptCost & { activeMs: number | null } {
  const prefix = raceOperationPrefix(race)
  const records = Object.values(state.operations).filter(
    (record) =>
      record.request.opId.startsWith(prefix) &&
      wasSent(record) &&
      (hasReviews || record.request.kind !== 'reviewer')
  )
  const time = totalsOf(state, records)?.activeMs
  return {
    ...costOf(state, records),
    activeMs: !time || time.remainingIsUpperBound ? null : (time.spent ?? 0)
  }
}

/** What one operation has cost and still holds. An operation nobody measured has no cost, not zero. */
export function operationCost(
  state: BudgetState,
  opId: string
): { usd: number | null; heldUsd: number | null; quality: BudgetQuality | 'none' } {
  const record = state.operations[opId]
  const totals = record ? totalsOf(state, [record]) : null
  const toUsd = (micros: number | null | undefined) =>
    micros === null || micros === undefined ? null : micros / MICROS_PER_DOLLAR
  return {
    usd: record && !wasSent(record) ? 0 : toUsd(totals?.spentMicros),
    heldUsd: toUsd(totals?.heldMicros),
    quality: totals?.quality ?? 'none'
  }
}

/** How long an attempt's agent turn was active; null while nobody has measured it, or ever paid. */
export function attemptActiveMs(
  { state, operations }: Pick<LoopBudgetRead, 'state' | 'operations'>,
  { n, attempt }: AttemptSlot
): number | null {
  const turns = operations.flatMap(({ opId, n: ofN, attempt: ofAttempt }) => {
    const record = state.operations[opId]
    const isTurn = record?.request.kind === 'worker' || record?.request.kind === 'retry'
    return ofN === n && ofAttempt === attempt && record && isTurn ? [record] : []
  })
  const times = turns.flatMap((record) => (wasSent(record) ? [record.activeMs] : []))
  return turns.length === 0 || times.includes(null)
    ? null
    : times.reduce<number>((sum, ms) => sum + (ms ?? 0), 0)
}

/**
 * Agent sessions whose total may still rise for the operation that used them last: work whose
 * usage is incomplete, and the newest turn or race, which a scan may have read before all of it was
 * logged.
 */
export function usageSources(
  state: BudgetState
): { opId: string; sourceKey: string; isMeasured: boolean }[] {
  const newest = lastSentWorkers(state)
  return Object.entries(state.sources).flatMap(([sourceKey, { opId }]) => {
    const record = state.operations[opId]
    if (!record || sourceKey.startsWith(CALL_SOURCE)) {
      return []
    }
    const isMeasured = !isUnmeasured(record, 'costMicros')
    if (isNestedOperation(opId)) {
      // it can work again at any time, and its reader says when nobody follows it any more
      return [{ opId, sourceKey, isMeasured }]
    }
    const isOpen = !isMeasured && (record.state === 'uncertain' || record.assumed !== null)
    return isOpen || (isMeasured && newest.includes(record))
      ? [{ opId, sourceKey, isMeasured }]
      : []
  })
}

/** Unmeasured work with no bound: while its limit is set, nothing more may start. */
function blocksWork(record: BudgetRecord, state: BudgetState): boolean {
  const limits = state.allowances[LOOP_ALLOWANCE_ID]?.limits ?? {}
  return (
    record.state === 'uncertain' &&
    (['costMicros', 'activeMs'] as const).some(
      (dimension) =>
        limits[dimension] !== undefined &&
        record.request.bound[dimension] === null &&
        isUnmeasured(record, dimension)
    )
  )
}

export function loopBudgetSummary(loop: StoredLoop, read: LoopBudgetRead): LoopBudgetSummary {
  const { state, operations, atWork } = read
  const totals = summarizeBudget(state, LOOP_ALLOWANCE_ID)
  const allowance = state.allowances[LOOP_ALLOWANCE_ID]
  if (!totals || !allowance) {
    throw new Error(`Loop ${loop.id} has no budget`)
  }
  const costMicros: LoopBudgetAmount = {
    spent: totals.spentMicros,
    held: totals.heldMicros,
    limit: totals.limitMicros,
    remaining: totals.remainingMicros,
    remainingIsUpperBound: totals.remainingIsUpperBound
  }
  const { limits, strict } = allowance
  const holdsTime = holdsRequiredTime(state)
  const enforcement: LoopBudgetSummary['enforcement'] = [
    ...(limits.iterations === undefined
      ? []
      : [{ limit: 'iterations' as const, when: 'before-dispatch' as const }]),
    ...(limits.activeMs === undefined
      ? []
      : [
          {
            limit: 'time' as const,
            when: strict.includes('activeMs') ? ('in-flight' as const) : ('between-turns' as const)
          }
        ]),
    ...(limits.costMicros === undefined
      ? []
      : [{ limit: 'cost' as const, when: 'between-turns' as const }]),
    ...(limits.resets === undefined
      ? []
      : [{ limit: 'resets' as const, when: 'before-dispatch' as const }]),
    ...(loop.config.budget?.maxConcurrency === undefined
      ? []
      : [{ limit: 'concurrency' as const, when: 'before-dispatch' as const }])
  ]
  return {
    costMicros,
    activeMs: { ...totals.activeMs },
    externalWaitMs: loop.externalWaitMs,
    iterations: { ...totals.iterations },
    resets: { ...totals.resets },
    concurrency: { ...totals.concurrency },
    quality: totals.quality,
    counts: { ...totals.counts },
    assumedMicros: totals.assumedMicros,
    enforcement,
    unmeasured: operations
      .flatMap(({ opId, n, attempt }) => {
        const record = state.operations[opId]
        return record && !atWork.has(opId) && (blocksWork(record, state) || holdsTime(record))
          ? [{ operationId: opId, kind: record.request.kind, n, attempt }]
          : []
      })
      .slice(-LOOP_UNMEASURED_LIMIT)
  }
}

function operationView(
  { state }: LoopBudgetRead,
  record: BudgetRecord,
  { n, attempt, explanation, createdAt }: LoopBudgetRead['operations'][number]
): LoopBudgetOperationView {
  const totals = totalsOf(state, [record])
  const quality = totals?.quality ?? 'unavailable'
  return {
    operationId: record.request.opId,
    kind: record.request.kind,
    state: record.state,
    n,
    attempt,
    costMicros: isFree(record) ? 0 : (totals?.spentMicros ?? null),
    quality: isFree(record) ? 'reported' : quality === 'none' ? 'unavailable' : quality,
    activeMs: record.activeMs,
    heldMicros: totals?.heldMicros ?? null,
    explanation,
    at: createdAt
  }
}

export function loopBudgetReport(
  loop: StoredLoop,
  read: LoopBudgetRead,
  events: LoopBudgetEventView[]
): LoopBudgetReport {
  const newest = read.operations
    .flatMap((row) => {
      const record = read.state.operations[row.opId]
      return record && record.state !== 'released' ? [{ row, record }] : []
    })
    .toSorted((a, b) => b.record.order - a.record.order)
  return {
    version: 1,
    summary: loopBudgetSummary(loop, read),
    operations: newest
      .slice(0, OPERATIONS_REPORTED)
      .map(({ row, record }) => operationView(read, record, row)),
    omittedOperations: Math.max(0, newest.length - OPERATIONS_REPORTED),
    events
  }
}
