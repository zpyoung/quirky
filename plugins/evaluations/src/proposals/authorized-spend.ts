import type { BudgetSummary } from '@quirky/plugin-sdk/budget-reservations'
import { z } from 'zod'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'

const micros = z.number().int()

/** The part of a budget summary that says whether anything is left. */
export const spendUsageSchema = z.strictObject({
  limitMicros: micros.nullable(),
  remainingMicros: micros.nullable(),
  /** Some usage was not fully measured, so less may be left. */
  remainingIsUpperBound: z.boolean()
})

export type SpendUsage = z.infer<typeof spendUsageSchema>

export function toSpendUsage(summary: BudgetSummary | null): SpendUsage | null {
  if (summary === null) {
    return null
  }
  const { limitMicros, remainingMicros, remainingIsUpperBound } = summary
  return { limitMicros, remainingMicros, remainingIsUpperBound }
}

/** Null when money is known to be left. Usage nobody measured is never counted as free. */
export function spendProblem(usage: SpendUsage | null): DecisionReason | null {
  if (usage === null) {
    return decisionReason('usage_unknown')
  }
  const { limitMicros, remainingMicros, remainingIsUpperBound } = usage
  if (limitMicros === null) {
    return decisionReason('budget_missing')
  }
  if (remainingMicros !== null && remainingMicros <= 0) {
    return decisionReason('budget_exhausted')
  }
  return remainingMicros === null || remainingIsUpperBound ? decisionReason('usage_unknown') : null
}
