import {
  emptyBudget,
  foldBudget,
  summarizeBudget,
  type BudgetAllowance,
  type BudgetState
} from '@quirky/plugin-sdk/budget-reservations'
import { z } from 'zod'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { Deployment } from './deployment-record'

const amount = z.number().int().nonnegative().nullable()

export const deploymentUsageSchema = z.strictObject({
  costMicros: z.strictObject({ spent: amount, remaining: amount }),
  /** Null when the deployment has no time limit. */
  activeMs: z.strictObject({ spent: amount, remaining: amount }).nullable()
})

export type DeploymentUsage = z.infer<typeof deploymentUsageSchema>

export const shadowAllowanceId = ({ id }: Deployment): string => `${id}:shadow`
export const trialAllowanceId = ({ id }: Deployment): string => `${id}:trial`

/** A ledger of its own. Shadow and trial work share one cap and are counted apart. */
export function openDeploymentBudget(deployment: Deployment): BudgetState {
  const { id, limits, exposure } = deployment
  const { costMicros, activeMs, concurrency } = limits
  const allowance = (
    allowanceId: string,
    parentId: string | null,
    own: BudgetAllowance['limits'],
    deadlineAt: number | null
  ): BudgetAllowance => ({ id: allowanceId, parentId, state: 'open', limits: own, deadlineAt })
  return [
    allowance(
      id,
      null,
      {
        costMicros,
        ...(activeMs === null ? {} : { activeMs }),
        ...(concurrency === null ? {} : { concurrency })
      },
      exposure.endsAt
    ),
    allowance(shadowAllowanceId(deployment), id, {}, null),
    allowance(trialAllowanceId(deployment), id, {}, null)
  ].reduce((state, entry) => {
    const { state: next, outcome } = foldBudget(state, { type: 'open', allowance: entry })
    if (!outcome.ok) {
      throw new Error(`deployment_budget_${outcome.reason}`)
    }
    return next
  }, emptyBudget())
}

/** Null when the ledger doesn't hold this deployment. */
export function deploymentUsage(
  budget: BudgetState,
  { id, limits }: Deployment
): DeploymentUsage | null {
  const summary = summarizeBudget(budget, id)
  return (
    summary && {
      costMicros: { spent: summary.spentMicros, remaining: summary.remainingMicros },
      activeMs:
        limits.activeMs === null
          ? null
          : { spent: summary.activeMs.spent, remaining: summary.activeMs.remaining }
    }
  )
}

/** The ledger keeps an unmeasured operation's bound held. Without a bound nothing is left to trust. */
export function usageProblems(
  { limits }: Deployment,
  usage: DeploymentUsage | null
): DecisionReason[] {
  if (usage === null) {
    return [decisionReason('usage_unknown')]
  }
  const { costMicros, activeMs } = usage
  const isUnbounded =
    costMicros.remaining === null ||
    (limits.activeMs !== null && (activeMs === null || activeMs.remaining === null))
  const isSpent = (spent: number | null, limit: number | null): boolean =>
    limit !== null && spent !== null && spent >= limit
  return [
    ...(isUnbounded ? [decisionReason('usage_unknown')] : []),
    ...(isSpent(costMicros.spent, limits.costMicros)
      ? [decisionReason('budget_exceeded', 'costMicros')]
      : []),
    ...(isSpent(activeMs?.spent ?? null, limits.activeMs)
      ? [decisionReason('budget_exceeded', 'activeMs')]
      : [])
  ]
}
