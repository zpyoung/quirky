import {
  emptyBudget,
  foldBudget,
  summarizeBudget,
  type BudgetAllowance,
  type BudgetState
} from '@quirky/plugin-sdk/budget-reservations'
import { z } from 'zod'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { Deployment, TrialTerms } from './deployment-record'

const amount = z.number().int().nonnegative().nullable()

export const deploymentUsageSchema = z.strictObject({
  costMicros: z.strictObject({ spent: amount, remaining: amount }),
  /** Null when the deployment has no time limit. */
  activeMs: z.strictObject({ spent: amount, remaining: amount }).nullable()
})

export type DeploymentUsage = z.infer<typeof deploymentUsageSchema>

const spendSchema = z.strictObject({
  /** Measured so far. Null is unknown. */
  spent: amount,
  /** What unfinished or unmeasured runs may still add. Null has no bound. */
  held: amount
})
/** The runs of both arms. */
export const trialSpendSchema = z.strictObject({ costMicros: spendSchema, activeMs: spendSchema })

export type TrialSpend = z.infer<typeof trialSpendSchema>

export const NO_TRIAL_SPEND: TrialSpend = {
  costMicros: { spent: 0, held: 0 },
  activeMs: { spent: 0, held: 0 }
}

export const shadowAllowanceId = ({ id }: Deployment): string => `${id}:shadow`

/** For shadow reviews. A hard cap: work without an enforced bound on its cost is refused. */
export function openDeploymentBudget(deployment: Deployment): BudgetState {
  const { id, limits, exposure } = deployment
  const { costMicros, activeMs, concurrency } = limits
  const allowance = (
    allowanceId: string,
    parentId: string | null,
    own: BudgetAllowance['limits'],
    deadlineAt: number | null
  ): BudgetAllowance => ({
    id: allowanceId,
    parentId,
    state: 'open',
    limits: own,
    strict: parentId === null ? ['costMicros'] : [],
    deadlineAt
  })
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
    allowance(shadowAllowanceId(deployment), id, {}, null)
  ].reduce((state, entry) => {
    const { state: next, outcome } = foldBudget(state, { type: 'open', allowance: entry })
    if (!outcome.ok) {
      throw new Error(`deployment_budget_${outcome.reason}`)
    }
    return next
  }, emptyBudget())
}

/** What shadow reviews have neither spent nor hold. Unknown leaves nothing. */
export function limitsLeft(budget: BudgetState, { id, limits }: Deployment): TrialTerms['limits'] {
  const shadow = summarizeBudget(budget, id)
  return {
    costMicros: shadow?.remainingMicros ?? 0,
    activeMs: limits.activeMs === null ? null : (shadow?.activeMs.remaining ?? 0)
  }
}

/** Why the runs of a trial leave no room for another one. */
export function trialLimitProblem(
  limits: TrialTerms['limits'],
  spend: TrialSpend | null
): DecisionReason | null {
  const amounts = ['costMicros', 'activeMs'] as const
  for (const name of amounts) {
    const limit = limits[name]
    const { spent = null, held = null } = spend?.[name] ?? {}
    if (limit !== null && (spent === null || held === null)) {
      return decisionReason('usage_unknown', name)
    }
    if (limit !== null && (spent ?? 0) + (held ?? 0) >= limit) {
      return decisionReason('budget_exceeded', name)
    }
  }
  return null
}

/** Shadow reviews and the trial share one limit. Null when either can't be read. */
export function deploymentUsage(
  budget: BudgetState,
  { id, limits }: Deployment,
  trial: TrialSpend | null
): DeploymentUsage | null {
  const shadow = summarizeBudget(budget, id)
  const total = (
    own: { spent: number | null; remaining: number | null },
    live: TrialSpend['costMicros']
  ): DeploymentUsage['costMicros'] => ({
    // at least this much; what nobody measured is held, or leaves no known remainder
    spent: (own.spent ?? 0) + (live.spent ?? 0),
    remaining:
      own.remaining === null || live.spent === null || live.held === null
        ? null
        : Math.max(0, own.remaining - live.spent - live.held)
  })
  return (
    shadow &&
    trial && {
      costMicros: total(
        { spent: shadow.spentMicros, remaining: shadow.remainingMicros },
        trial.costMicros
      ),
      activeMs: limits.activeMs === null ? null : total(shadow.activeMs, trial.activeMs)
    }
  )
}

/**
 * The ledger keeps an unmeasured operation's bound held. Without a bound nothing is left to trust.
 * Held money counts in a trial, whose runs may use all of it. A shadow review can't pass its bound.
 */
export function usageProblems(
  { limits }: Deployment,
  usage: DeploymentUsage | null,
  countsHeld: boolean
): DecisionReason[] {
  if (usage === null) {
    return [decisionReason('usage_unknown')]
  }
  const { costMicros, activeMs } = usage
  const isUnbounded =
    costMicros.remaining === null ||
    (limits.activeMs !== null && (activeMs === null || activeMs.remaining === null))
  const isSpent = (amounts: DeploymentUsage['activeMs'], limit: number | null): boolean =>
    limit !== null &&
    amounts !== null &&
    ((amounts.spent ?? 0) >= limit || (countsHeld && amounts.remaining === 0))
  return [
    ...(isUnbounded ? [decisionReason('usage_unknown')] : []),
    ...(isSpent(costMicros, limits.costMicros)
      ? [decisionReason('budget_exceeded', 'costMicros')]
      : []),
    ...(isSpent(activeMs, limits.activeMs) ? [decisionReason('budget_exceeded', 'activeMs')] : [])
  ]
}
