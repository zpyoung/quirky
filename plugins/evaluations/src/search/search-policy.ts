import { z } from 'zod'
import { COMPARISON_CANDIDATE_LIMIT } from '@quirky/plugin-sdk/objective-comparison'
import { decisionReason, tokenSchema, type DecisionReason } from '../evidence/evidence-records'
import type { SearchObjective } from '../evidence/search-objective'
import { searchTarget } from './development-score'

const positive = z.number().int().positive()
const amountNames = ['costMicros', 'activeMs'] as const

export const operationBoundSchema = z.strictObject({ costMicros: positive, activeMs: positive })

/** One worker unless someone recorded which bottleneck more of them should remove. */
export const searchPolicySchema = z.strictObject({
  workers: positive.max(16).default(1),
  lineage: z.enum(['independent', 'share-verified']).default('independent'),
  justification: z
    .strictObject({
      bottleneck: z.string().min(1).max(1024),
      evidenceIds: z.array(tokenSchema).min(1).max(64)
    })
    .nullable()
    .default(null),
  models: z.array(tokenSchema).min(1).max(8),
  seed: tokenSchema,
  stretchTargets: z.array(z.number()).max(16).default([]),
  leaseMs: positive,
  draftBound: operationBoundSchema,
  /** A cost of 0 means the check itself costs no money. */
  scoreBound: operationBoundSchema.extend({ costMicros: z.number().int().nonnegative() }),
  /** `enforced` only when the runner really stops work at its bound. */
  bounds: z.enum(['enforced', 'estimate']),
  /** Caps that nothing may go past. They need enforced bounds. */
  hardLimits: z.array(z.enum(amountNames)).max(2),
  /** Hints, referees and paid retries. Null permits none. */
  support: z
    .strictObject({
      concurrency: positive.max(16),
      callsPerAttempt: positive.max(100),
      bound: operationBoundSchema
    })
    .nullable()
    .default(null)
})

export type SearchPolicy = z.infer<typeof searchPolicySchema>

/** Enough to check every draft that can be under way at once. */
export function scoringReserve({ workers, scoreBound }: SearchPolicy) {
  return {
    costMicros: workers * scoreBound.costMicros,
    activeMs: workers * scoreBound.activeMs
  }
}

export function policyProblems(objective: SearchObjective, policy: SearchPolicy): DecisionReason[] {
  const { limits } = objective
  const { range } = searchTarget(objective)
  const reserve = scoringReserve(policy)
  return [
    ...(policy.workers > 1 && policy.justification === null
      ? [decisionReason('parallel_needs_justification')]
      : []),
    ...(policy.hardLimits.length > 0 && policy.bounds !== 'enforced'
      ? [decisionReason('hard_limit_needs_enforced_bounds')]
      : []),
    ...policy.stretchTargets
      .filter((value) => range !== null && (value < range.min || value > range.max))
      .map((value) => decisionReason('stretch_target_out_of_range', String(value))),
    ...amountNames
      .filter((name) => policy.draftBound[name] + reserve[name] > limits[name])
      .map((name) => decisionReason('budget_below_one_attempt', name)),
    ...(limits.attempts >= COMPARISON_CANDIDATE_LIMIT
      ? [decisionReason('attempts_above_comparison_limit', String(COMPARISON_CANDIDATE_LIMIT - 1))]
      : [])
  ]
}
