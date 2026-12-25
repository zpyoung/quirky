import { z } from 'zod'
import { artifactChangeSchema } from '../evidence/artifact-changes'
import { budgetStateSchema } from '../evidence/budget-state'
import {
  actorSchema,
  candidateRefSchema,
  configurationDigest,
  decisionReasonSchema,
  epochMsSchema,
  sha256Schema,
  tokenSchema
} from '../evidence/evidence-records'
import { shortlistFreezeSchema } from '../evidence/search-objective'
import { developmentScoreSchema, type DevelopmentScore } from './search-score'
import { searchPolicySchema } from './search-policy'

const count = z.number().int().nonnegative()

/** Everything a worker is pinned to. It never changes once planned. */
export const plannedAttemptSchema = z.strictObject({
  attemptId: tokenSchema,
  laneId: tokenSchema,
  laneOrdinal: count,
  /** Null starts from the baseline. */
  parentAttemptId: tokenSchema.nullable(),
  parentDigest: sha256Schema,
  model: tokenSchema,
  seed: tokenSchema,
  stretchTarget: z.number().nullable()
})

export const searchAttemptSchema = plannedAttemptSchema.extend({
  /** `cancelled` never reached a worker. `discarded` did, so its cost stays. */
  state: z.enum([
    'reserved',
    'drafting',
    'drafted',
    'scoring',
    'scored',
    'uncertain',
    'discarded',
    'cancelled'
  ]),
  draftTry: count,
  scoreTry: count,
  worker: actorSchema.nullable(),
  scratchId: tokenSchema.nullable(),
  leaseExpiresAt: epochMsSchema.nullable(),
  draftDigest: sha256Schema.nullable(),
  candidate: candidateRefSchema.nullable(),
  changes: z.array(artifactChangeSchema),
  score: developmentScoreSchema.nullable(),
  standing: z.enum(['best', 'alternative', 'rejected']).nullable(),
  /** Its result came back after its lease. */
  isLate: z.boolean(),
  reasons: z.array(decisionReasonSchema)
})

export const searchStateSchema = z.strictObject({
  version: z.literal(1),
  searchId: tokenSchema,
  objectiveDigest: sha256Schema,
  policy: searchPolicySchema,
  phase: z.enum(['searching', 'stopping', 'stopped', 'frozen', 'empty']),
  baselineScore: developmentScoreSchema,
  attempts: z.record(tokenSchema, searchAttemptSchema),
  /** Attempt IDs as planned. Ties are settled in this order, not by who finished first. */
  order: z.array(tokenSchema),
  bestAttemptId: tokenSchema.nullable(),
  attemptsSinceProgress: count,
  budget: budgetStateSchema,
  shortlist: shortlistFreezeSchema.nullable(),
  stopReason: decisionReasonSchema.nullable(),
  openedAt: epochMsSchema,
  stoppedAt: epochMsSchema.nullable()
})

export type PlannedAttempt = z.infer<typeof plannedAttemptSchema>
export type SearchAttempt = z.infer<typeof searchAttemptSchema>
export type SearchState = z.infer<typeof searchStateSchema>
export type ScoredAttempt = SearchAttempt & { score: DevelopmentScore }

export function findAttempt(state: SearchState, attemptId: string): SearchAttempt | null {
  return Object.hasOwn(state.attempts, attemptId) ? state.attempts[attemptId] : null
}

export function attemptsInOrder(state: SearchState): SearchAttempt[] {
  return state.order.map((attemptId) => state.attempts[attemptId])
}

export function scoredAttempts(state: SearchState): ScoredAttempt[] {
  return attemptsInOrder(state).flatMap((attempt) =>
    attempt.state === 'scored' && attempt.score ? [{ ...attempt, score: attempt.score }] : []
  )
}

export function isActive({ state }: SearchAttempt): boolean {
  return state === 'reserved' || state === 'drafting' || state === 'drafted' || state === 'scoring'
}

export function withAttempt(state: SearchState, attempt: SearchAttempt): SearchState {
  return { ...state, attempts: { ...state.attempts, [attempt.attemptId]: attempt } }
}

/** Why someone or something outside the search ended it. */
export type CancelReason = 'cancelled' | 'cases_changed'

const HARD_STOPS = new Set<string>(['cancelled', 'cases_changed', 'deadline_passed'])

/** Whether a stop ends checks too, not just drafting. */
export function isHardStop({ stopReason }: SearchState): boolean {
  return stopReason !== null && HARD_STOPS.has(stopReason.code)
}

export function candidateDigestOf({ candidate }: SearchAttempt): string | null {
  return candidate && configurationDigest(candidate.configuration)
}
