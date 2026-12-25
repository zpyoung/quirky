import {
  emptyBudget,
  foldBudget,
  type BudgetEvent,
  type BudgetOperation,
  type BudgetQuality,
  type BudgetState
} from '@quirky/plugin-sdk/budget-reservations'
import { canonicalDigest } from '../evidence/canonical-digest'
import type { SearchObjective } from '../evidence/search-objective'
import { scoringReserve, type SearchPolicy } from './search-policy'
import type { SearchAttempt } from './search-state'

/** `costMicros` is this one operation's running total. Null is unknown, never free. */
export type OperationUsage = {
  costMicros: number | null
  quality: BudgetQuality
  activeMs: number | null
  /** The total can't grow any more. */
  isFinal: boolean
}

/** For work whose cost nobody told us, or that never ran. */
export const NO_USAGE: OperationUsage = {
  costMicros: null,
  quality: 'unavailable',
  activeMs: null,
  isFinal: false
}

export type BudgetStep = { ok: true; budget: BudgetState } | { ok: false; refusal: string }

export function applyBudget(budget: BudgetState, events: readonly BudgetEvent[]): BudgetStep {
  let current = budget
  for (const event of events) {
    const { state, outcome } = foldBudget(current, event)
    if (!outcome.ok) {
      return { ok: false, refusal: outcome.reason }
    }
    current = state
  }
  return { ok: true, budget: current }
}

export function openSearchBudget(
  searchId: string,
  objective: SearchObjective,
  policy: SearchPolicy
): BudgetStep {
  const { costMicros, activeMs, attempts, deadlineAt } = objective.limits
  return applyBudget(emptyBudget(), [
    {
      type: 'open',
      allowance: {
        id: searchId,
        parentId: null,
        state: 'open',
        limits: {
          costMicros,
          activeMs,
          iterations: attempts,
          concurrency: policy.workers
        },
        strict: [...policy.hardLimits],
        finalReserve: scoringReserve(policy),
        deadlineAt
      }
    }
  ])
}

export const draftOperationId = ({ attemptId, draftTry }: SearchAttempt): string =>
  `${attemptId}:draft:${draftTry}`

export const scoreOperationId = ({ attemptId, scoreTry }: SearchAttempt): string =>
  `${attemptId}:score:${scoreTry}`

function buildOperation(
  policy: SearchPolicy,
  bound: { costMicros: number; activeMs: number },
  request: Pick<BudgetOperation, 'opId' | 'allowanceId' | 'kind' | 'pool' | 'round' | 'uses'>
): BudgetOperation {
  const isMetered = bound.costMicros > 0
  const operation = {
    ...request,
    slots: 1,
    metered: isMetered,
    bound: { costMicros: isMetered ? bound.costMicros : null, activeMs: bound.activeMs },
    boundKind: {
      costMicros: isMetered ? policy.bounds : ('none' as const),
      activeMs: policy.bounds
    }
  }
  return { ...operation, digest: canonicalDigest('search-operation', operation) }
}

export function draftOperation(
  policy: SearchPolicy,
  opId: string,
  allowanceId: string
): BudgetOperation {
  return buildOperation(policy, policy.draftBound, {
    opId,
    allowanceId,
    kind: 'worker',
    pool: 'work',
    round: null,
    uses: { iterations: 1 }
  })
}

export function scoreOperation(policy: SearchPolicy, attempt: SearchAttempt): BudgetOperation {
  return buildOperation(policy, policy.scoreBound, {
    opId: scoreOperationId(attempt),
    allowanceId: attempt.attemptId,
    kind: 'evaluator',
    pool: 'final',
    round: draftOperationId(attempt),
    uses: {}
  })
}

/** Each attempt has its own allowance without limits, which is what adds up its cost. */
export function reserveDraft(
  budget: BudgetState,
  policy: SearchPolicy,
  attempt: SearchAttempt,
  searchId: string,
  now: number
): BudgetStep {
  return applyBudget(budget, [
    {
      type: 'open',
      allowance: { id: attempt.attemptId, parentId: searchId, state: 'open', limits: {} }
    },
    {
      type: 'reserve',
      operation: draftOperation(policy, draftOperationId(attempt), attempt.attemptId),
      now
    }
  ])
}

function usageEvents(opId: string, usage: OperationUsage): BudgetEvent[] {
  const { costMicros, quality, isFinal } = usage
  return costMicros === null
    ? []
    : [
        { type: 'bind', opId, sourceKey: opId, baselineMicros: 0 },
        {
          type: 'observe',
          sourceKey: opId,
          opId,
          cumulativeMicros: costMicros,
          quality,
          final: isFinal
        }
      ]
}

/** Ends an operation. Without a complete cost and time its bound stays held, but not its slot. */
export function finishOperation(
  budget: BudgetState,
  opId: string,
  usage: OperationUsage
): BudgetStep {
  return applyBudget(budget, [
    ...usageEvents(opId, usage),
    {
      type: 'finish',
      opId,
      quality: usage.isFinal ? usage.quality : 'partial',
      activeMs: usage.activeMs
    }
  ])
}

/** A reading for running, ended or supposedly unsent work. Repeats charge nothing. */
export function recordUsage(budget: BudgetState, opId: string, usage: OperationUsage): BudgetStep {
  if (operationState(budget, opId) === null) {
    return { ok: false, refusal: 'operation-unknown' }
  }
  const read = applyBudget(budget, usageEvents(opId, usage))
  const state = read.ok ? operationState(read.budget, opId) : null
  return read.ok && (state === 'uncertain' || state === 'settled')
    ? finishOperation(read.budget, opId, usage)
    : read
}

/** As if nothing more is charged for these, to see whether it helps to wait for their cost. */
export function assumeNoMoreCost(budget: BudgetState, opIds: readonly string[]): BudgetState {
  let current = budget
  for (const opId of opIds) {
    const costMicros = current.operations[opId].readings[opId]?.costMicros ?? 0
    const ended = finishOperation(current, opId, {
      costMicros,
      quality: 'reported',
      activeMs: 0,
      isFinal: true
    })
    current = ended.ok ? ended.budget : current
  }
  return current
}

export function operationState(budget: BudgetState, opId: string) {
  return Object.hasOwn(budget.operations, opId) ? budget.operations[opId].state : null
}

/** For an attempt nobody hears from: what was sent keeps its bound held, but not its slot. */
export function abandonAttempt(budget: BudgetState, attemptId: string): BudgetStep {
  const freed = releaseUnsent(budget, attemptId)
  return applyBudget(
    freed,
    Object.values(freed.operations)
      .filter(({ state, request }) => state === 'dispatched' && request.allowanceId === attemptId)
      .map(({ request }) => ({
        type: 'finish',
        opId: request.opId,
        quality: 'unavailable',
        activeMs: null
      }))
  )
}

/** Gives back what an attempt holds for work that was never sent. */
export function releaseUnsent(budget: BudgetState, attemptId: string): BudgetState {
  const released = applyBudget(
    budget,
    Object.values(budget.operations)
      .filter(({ state, request }) => state === 'reserved' && request.allowanceId === attemptId)
      .map(({ request }) => ({ type: 'release', opId: request.opId }))
  )
  return released.ok ? released.budget : budget
}
