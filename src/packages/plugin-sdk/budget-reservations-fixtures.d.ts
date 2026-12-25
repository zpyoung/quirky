import type { BudgetEvent, BudgetOutcome, BudgetSummary } from './budget-reservations.js'

/** Fold each event in order from `emptyBudget()` and compare each outcome, then the summary. */
export const BUDGET_FIXTURES: {
  name: string
  steps: { event: BudgetEvent; outcome: BudgetOutcome }[]
  /** The fields of `summarizeBudget(state, 'loop')` the case is about. */
  summary: Partial<BudgetSummary>
}[]
