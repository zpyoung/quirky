import { z } from 'zod'
import { BUDGET_VERSION, type BudgetState } from '@quirky/plugin-sdk/budget-reservations'

function isBudgetState(value: unknown): value is BudgetState {
  return (
    typeof value === 'object' &&
    value !== null &&
    'version' in value &&
    value.version === BUDGET_VERSION &&
    ['allowances', 'operations', 'sources', 'grants'].every((key) => Object.hasOwn(value, key))
  )
}

export const budgetStateSchema = z.custom<BudgetState>(isBudgetState)
