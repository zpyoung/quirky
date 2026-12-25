import {
  emptyBudget,
  summarizeBudget,
  type BudgetAmount,
  type BudgetOperation,
  type BudgetQuality,
  type BudgetState
} from '@quirky/plugin-sdk/budget-reservations'
import type { ExperimentPlan } from './experiment-plan'
import { foldBudgetEvents } from './trial-budget'

export type RepairUsage = {
  /** Measured spending. Null when nothing was measured. */
  costMicros: number | null
  quality: BudgetQuality | 'none'
  /** Spending plus the full bound of everything not measured yet. Null without a bound. */
  chargedMicros: number | null
  /** Null while the time of any operation is unknown. */
  activeMs: number | null
  repairs: number
  resets: number
  checks: number
  refereeCalls: number
  failedRefereeCalls: number
}

/** One ledger per trial. It outlives a reset, so a new session never gets a new allowance. */
export function openRepairLedger(
  operationId: string,
  perTrial: ExperimentPlan['limits']['perTrial'],
  strict: BudgetAmount[] = []
): BudgetState {
  const { budget, refusal } = foldBudgetEvents(emptyBudget(), [
    {
      type: 'open',
      allowance: { id: operationId, parentId: null, state: 'open', limits: perTrial, strict }
    }
  ])
  if (refusal) {
    throw new Error(`repair_budget_refused:${refusal.reason}`)
  }
  return budget
}

/** `failedOperationIds` names calls without an answer. They still count, and still cost. */
export function repairUsage(
  budget: BudgetState,
  failedOperationIds: readonly string[] = []
): RepairUsage | null {
  const root = Object.values(budget.allowances).find(({ parentId }) => parentId === null)
  const summary = root ? summarizeBudget(budget, root.id) : null
  if (summary === null) {
    return null
  }
  const sent = Object.values(budget.operations).filter(
    ({ state }) => state !== 'reserved' && state !== 'released'
  )
  const countOf = (...kinds: BudgetOperation['kind'][]): number =>
    sent.filter(({ request }) => kinds.includes(request.kind)).length
  const { spentMicros, heldMicros, quality, activeMs } = summary
  return {
    costMicros: spentMicros,
    quality,
    chargedMicros: heldMicros === null ? null : (spentMicros ?? 0) + heldMicros,
    activeMs: sent.length === 0 ? 0 : activeMs.remainingIsUpperBound ? null : activeMs.spent,
    repairs: countOf('correction', 'retry'),
    resets: countOf('reset'),
    checks: countOf('check', 'evaluator'),
    refereeCalls: countOf('referee'),
    failedRefereeCalls: sent.filter(
      ({ request }) => request.kind === 'referee' && failedOperationIds.includes(request.opId)
    ).length
  }
}
