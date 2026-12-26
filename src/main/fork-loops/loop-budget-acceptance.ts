import type { LoopBudgetEventView } from '../../shared/fork-loops/loop-budget-report'
import { formatLoopLimit } from '../../shared/fork-loops/loop-budget-changes'
import { formatMicros } from '../../shared/fork-loops/loop-dollars'
import { moveActionRevision } from './loop-action-revision'
import { isUnmeasured } from './loop-budget-records'
import { LOOP_ALLOWANCE_ID } from './loop-budget-state'
import type { LoopBudgetTransaction } from './loop-budget-store'

export type AcceptedUsage = {
  opId: string
  assumedMicros: number | null
  assumedActiveMs: number | null
  by: LoopBudgetEventView['by']
}
export type UsageAcceptance = 'accepted' | 'not-uncertain' | 'cost-required' | 'time-required'

/** Counts what a person says unmeasured usage came to. */
export function acceptUnmeasuredUsage(
  transaction: LoopBudgetTransaction,
  accepted: AcceptedUsage,
  now: number
): UsageAcceptance {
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
  const outcome = transaction.fold({ type: 'grant', now, ...grant })
  if (!outcome.ok) {
    return outcome.dimension === 'activeMs' ? 'time-required' : 'cost-required'
  }
  const cost = assumedMicros === null ? 'an unknown cost' : formatMicros(assumedMicros)
  const time =
    assumedActiveMs === null ? '' : ` and ${formatLoopLimit('activeMs', assumedActiveMs)}`
  if (transaction.loop.state === 'paused') {
    moveActionRevision(transaction.db, transaction.loop.id)
  }
  transaction.granted(grant, `accepted unmeasured usage as ${cost}${time}`, by)
  return 'accepted'
}
