import { summarizeBudget } from '@quirky/plugin-sdk/budget-reservations'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { SearchObjective } from '../evidence/search-objective'
import { reachesTarget } from './candidate-retention'
import { applyBudget, draftOperation } from './search-budget'
import {
  attemptsInOrder,
  isActive,
  isHardStop,
  scoredAttempts,
  type SearchState
} from './search-state'

/** One draft may break its own check. After two in a row it is the checks that don't work. */
const UNSCORED_IN_A_ROW = 2

function unscoredInARow(state: SearchState): number {
  const checked = attemptsInOrder(state).filter(
    ({ candidate, state: status }) =>
      candidate !== null && (status === 'scored' || status === 'discarded')
  )
  return checked.length - 1 - checked.findLastIndex(({ score }) => score !== null)
}

function fundingProblem(state: SearchState, now: number): DecisionReason | null {
  const usage = summarizeBudget(state.budget, state.searchId)
  if (!usage) {
    return decisionReason('budget_unreadable')
  }
  const isSpent =
    (usage.spentMicros ?? 0) >= (usage.limitMicros ?? Infinity) ||
    (usage.activeMs.spent ?? 0) >= (usage.activeMs.limit ?? Infinity)
  if (isSpent) {
    return decisionReason('budget_exhausted', 'limit-reached')
  }
  if (usage.concurrency.used > 0 || attemptsInOrder(state).some(isActive)) {
    return null
  }
  const next = applyBudget(state.budget, [
    {
      type: 'reserve',
      operation: draftOperation(state.policy, 'next-draft', state.searchId),
      now
    }
  ])
  return next.ok
    ? null
    : next.refusal === 'iterations-limit'
      ? decisionReason('attempts_used')
      : decisionReason('budget_exhausted', next.refusal)
}

/** Why no new draft may start. Money and attempts only count as used up once nothing is running. */
export function searchStopReason(
  objective: SearchObjective,
  state: SearchState,
  now: number
): DecisionReason | null {
  if (state.stopReason) {
    return state.stopReason
  }
  if (now >= objective.limits.deadlineAt) {
    return decisionReason('deadline_passed')
  }
  const reached = scoredAttempts(state).find(
    ({ standing, score }) => standing !== 'rejected' && reachesTarget(objective, score)
  )
  if (reached) {
    return decisionReason(
      'target_reached',
      reached.attemptId,
      reached.score.evidence.map(({ id }) => id)
    )
  }
  const unsent = attemptsInOrder(state).filter((attempt) => attempt.state === 'cancelled').length
  if (unsent > objective.limits.attempts) {
    return decisionReason('attempts_not_sent', String(unsent))
  }
  const unscored = unscoredInARow(state)
  if (unscored >= UNSCORED_IN_A_ROW) {
    return decisionReason('checks_failed', String(unscored))
  }
  return state.attemptsSinceProgress >= objective.stopAfterAttemptsWithoutProgress
    ? decisionReason('no_progress', String(state.attemptsSinceProgress))
    : fundingProblem(state, now)
}

export type OutstandingWork = {
  attemptId: string
  /** Null for a draft that still needs its check. */
  operationId: string | null
  action: 'run' | 'cancel' | 'reconcile' | 'check'
}

/** What the owner still has to end, cancel or find the cost of. */
export function outstandingWork(state: SearchState): OutstandingWork[] {
  const operations = Object.values(state.budget.operations).flatMap(
    ({ state: status, request }): OutstandingWork[] => {
      if (status === 'settled' || status === 'released') {
        return []
      }
      const isCancelled =
        state.phase !== 'searching' && (request.pool === 'work' || isHardStop(state))
      return [
        {
          attemptId: request.allowanceId,
          operationId: request.opId,
          action: status === 'uncertain' ? 'reconcile' : isCancelled ? 'cancel' : 'run'
        }
      ]
    }
  )
  const unchecked = attemptsInOrder(state)
    .filter((attempt) => attempt.state === 'drafted')
    .map(({ attemptId }) => ({ attemptId, operationId: null, action: 'check' as const }))
  return [...operations, ...unchecked]
}
