import type { BudgetEvent } from '@quirky/plugin-sdk/budget-reservations'
import { z } from 'zod'
import { budgetStateSchema } from '../evidence/budget-state'
import { foldBudgetEvents } from '../experiments/trial-budget'
import { openDeploymentBudget } from './deployment-budget'
import type { Deployment } from './deployment-record'
import { shadowReviewSchema } from './shadow-review'

export const shadowLedgerSchema = z.strictObject({
  budget: budgetStateSchema,
  /** From the moment the money is held. Until its result comes a review counts as incomplete. */
  reviews: z.array(shadowReviewSchema)
})

export type ShadowLedger = z.infer<typeof shadowLedgerSchema>

export function openShadowLedger(deployment: Deployment): ShadowLedger {
  return { budget: openDeploymentBudget(deployment), reviews: [] }
}

/** Throws when the budget refuses, so nothing of the step is saved. */
export function spend(ledger: ShadowLedger, events: readonly BudgetEvent[]): ShadowLedger {
  const { budget, refusal } = foldBudgetEvents(ledger.budget, events)
  if (refusal) {
    throw new Error(`shadow_budget_refused:${refusal.reason}`)
  }
  return { ...ledger, budget }
}
