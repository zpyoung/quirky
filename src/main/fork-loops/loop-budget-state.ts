import {
  foldBudget,
  summarizeBudget,
  type BudgetEvent,
  type BudgetState,
  type BudgetSummary
} from '../../packages/plugin-sdk/budget-reservations'
import { loopBudgetTerms } from '../../shared/fork-loops/loop-budget-terms'
import type { StoredLoop } from './loop-database'

/** A loop has one allowance. Nested ones wait for work that shares it. */
export const LOOP_ALLOWANCE_ID = 'loop'

/** Which attempt an operation belongs to, and why it was funded. */
export type LoopOperationNote = {
  n: number | null
  attempt: number | null
  rule?: string
  explanation?: string
}

export type StoredLoopOperation = {
  opId: string
  n: number | null
  attempt: number | null
  explanation: string | null
  createdAt: number
}

export type LoopBudgetRead = {
  state: BudgetState
  /** False until the loop's first write; `state` is then what that write would open. */
  opened: boolean
  operations: readonly StoredLoopOperation[]
  /** Agents that the loop's agents started and that still work, so their cost can't be known yet. */
  atWork: ReadonlySet<string>
}

export function loopBudgetTotals(state: BudgetState): BudgetSummary {
  const totals = summarizeBudget(state, LOOP_ALLOWANCE_ID)
  if (!totals) {
    throw new Error('The loop budget has no allowance')
  }
  return totals
}

export function withLoopTerms(
  state: BudgetState,
  loop: Pick<StoredLoop, 'config'>,
  phase: 'open' | 'closed'
): BudgetState {
  return {
    ...state,
    allowances: {
      [LOOP_ALLOWANCE_ID]: {
        id: LOOP_ALLOWANCE_ID,
        parentId: null,
        state: phase,
        ...loopBudgetTerms(loop.config),
        deadlineAt: null,
        opening: LOOP_ALLOWANCE_ID
      }
    }
  }
}

/** Folds events with no limits, for spending that has already happened. */
export function recordPastSpending(
  state: BudgetState,
  events: readonly BudgetEvent[]
): BudgetState {
  const allowance = state.allowances[LOOP_ALLOWANCE_ID]
  if (!allowance) {
    throw new Error('The loop budget has no allowance')
  }
  const unlimited = { ...allowance, state: 'open' as const, limits: {}, strict: [] }
  const changed = foldAll({ ...state, allowances: { [LOOP_ALLOWANCE_ID]: unlimited } }, events)
  return { ...changed, allowances: state.allowances }
}

/** Folds events that must all be accepted; a refusal is a bug in the caller. */
function foldAll(state: BudgetState, events: readonly BudgetEvent[]): BudgetState {
  return events.reduce((current, event) => {
    const { state: next, outcome } = foldBudget(current, event)
    if (!outcome.ok) {
      throw new Error(`Loop budget refused ${event.type}: ${outcome.reason}`)
    }
    return next
  }, state)
}
