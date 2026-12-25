import {
  emptyBudget,
  foldBudget,
  summarizeBudget,
  type BudgetEvent,
  type BudgetOperation,
  type BudgetRefusal,
  type BudgetEventProblem,
  type BudgetState,
  type BudgetSummary
} from '@quirky/plugin-sdk/budget-reservations'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  BUDGET_AMOUNTS,
  experimentArms,
  type ExperimentPlan,
  type FrozenPlan
} from './experiment-plan'
import type { TrialUsage } from './trial-result'
import type { PlannedTrial } from './trial-schedule'

type BudgetStep = {
  budget: BudgetState
  refusal: { reason: BudgetRefusal | BudgetEventProblem; allowanceId: string | null } | null
}

/** Applies all events or none. */
export function foldBudgetEvents(budget: BudgetState, events: readonly BudgetEvent[]): BudgetStep {
  let next = budget
  for (const event of events) {
    const { state, outcome } = foldBudget(next, event)
    if (!outcome.ok) {
      const { reason, allowanceId = null } = outcome
      return { budget, refusal: { reason, allowanceId } }
    }
    next = state
  }
  return { budget: next, refusal: null }
}

/** A slash can't occur in either ID, so no arm shares an allowance ID with the experiment. */
function armAllowanceId({ experimentId }: ExperimentPlan, armId: string): string {
  return `${experimentId}/${armId}`
}

export function openExperimentBudget(plan: ExperimentPlan): BudgetState {
  const { experimentId, limits } = plan
  const { budget, refusal } = foldBudgetEvents(emptyBudget(), [
    {
      type: 'open',
      allowance: {
        id: experimentId,
        parentId: null,
        state: 'open',
        limits: limits.experiment,
        strict: limits.strict,
        finalReserve: limits.finalReserve,
        deadlineAt: limits.deadlineAt
      }
    },
    ...experimentArms(plan).map(({ armId }) => ({
      type: 'open' as const,
      allowance: {
        id: armAllowanceId(plan, armId),
        parentId: experimentId,
        state: 'open' as const,
        limits: limits.perArm,
        strict: limits.strict
      }
    }))
  ])
  if (refusal) {
    throw new Error(`experiment_budget_refused:${refusal.reason}`)
  }
  return budget
}

/** Each attempt has its own ID, because a released operation can't be reserved again. */
export function trialOperationId(operationId: string, attempt: number): string {
  return `${operationId}:a${attempt}`
}

export function trialOperation(
  { plan, digest }: FrozenPlan,
  { operationId, armId }: PlannedTrial,
  attempt: number
): BudgetOperation {
  const { perTrial, bounds } = plan.limits
  return {
    opId: trialOperationId(operationId, attempt),
    digest: canonicalDigest('trial-request', [digest, operationId]),
    allowanceId: armAllowanceId(plan, armId),
    kind: 'nested-run',
    pool: 'work',
    round: null,
    slots: 1,
    uses: {},
    metered: true,
    bound: { costMicros: perTrial.costMicros, activeMs: perTrial.activeMs },
    boundKind: { costMicros: bounds, activeMs: bounds }
  }
}

/** Every trial has its own ledger, so its running total starts at zero. */
export function bindOwnUsage(opId: string): BudgetEvent {
  return {
    type: 'bind',
    opId,
    sourceKey: opId,
    baselineMicros: 0,
    baselineQuality: 'reported'
  }
}

/** Whether every level can still pay for this block and for what open blocks haven't reserved. */
export function canPayForBlock(
  plan: ExperimentPlan,
  budget: BudgetState,
  block: readonly PlannedTrial[],
  owed: readonly PlannedTrial[]
): boolean {
  const { perTrial, finalReserve } = plan.limits
  const needed = [...block, ...owed]
  const levels = [
    { id: plan.experimentId, trials: needed.length, reserve: finalReserve },
    ...experimentArms(plan).map(({ armId }) => ({
      id: armAllowanceId(plan, armId),
      trials: needed.filter((trial) => trial.armId === armId).length,
      reserve: { costMicros: 0, activeMs: 0 }
    }))
  ]
  return levels.every(({ id, trials, reserve }) => {
    const summary = summarizeBudget(budget, id)
    const remaining = {
      costMicros: summary?.remainingMicros ?? null,
      activeMs: summary?.activeMs.remaining ?? null
    }
    return BUDGET_AMOUNTS.every((amount) => {
      const left = remaining[amount]
      return trials === 0 || (left !== null && left - reserve[amount] >= perTrial[amount] * trials)
    })
  })
}

function usageOf(summary: BudgetSummary | null): TrialUsage {
  if (summary === null || summary.quality === 'none') {
    return summary === null
      ? { costMicros: null, costQuality: 'unavailable', elapsedMs: null }
      : { costMicros: 0, costQuality: 'reported', elapsedMs: 0 }
  }
  return {
    costMicros: summary.spentMicros,
    costQuality: summary.quality,
    elapsedMs: summary.activeMs.remainingIsUpperBound ? null : summary.activeMs.spent
  }
}

/** Every trial of the arm that was sent, whatever came of it. */
export function armUsage(plan: ExperimentPlan, budget: BudgetState, armId: string): TrialUsage {
  return usageOf(summarizeBudget(budget, armAllowanceId(plan, armId)))
}

/** Sums all attempts at one trial. Money that was sent but not fully measured stays partial. */
export function trialUsage(
  budget: BudgetState,
  rootId: string,
  operationId: string,
  attempts: number
): TrialUsage {
  const ids = Array.from({ length: attempts }, (_, index) =>
    trialOperationId(operationId, index + 1)
  ).filter((id) => Object.hasOwn(budget.operations, id))
  const operations = Object.fromEntries(ids.map((id) => [id, budget.operations[id]]))
  return usageOf(summarizeBudget({ ...budget, operations }, rootId))
}
