import { z } from 'zod'
import { allowedChangeSchema, artifactPathSchema } from '../evidence/artifact-changes'
import {
  epochMsSchema,
  metricDefinitionSchema,
  sha256Schema,
  tokenSchema
} from '../evidence/evidence-records'
import type { SearchObjective } from '../evidence/search-objective'
import { searchTarget } from './development-score'
import { attemptsInOrder, findAttempt, type SearchState } from './search-state'

const { id, unit, direction, limit } = metricDefinitionSchema.shape

/** All that a worker is told. Strict, so nothing else can be added to a stored request. */
export const workerBriefSchema = z.strictObject({
  version: z.literal(1),
  attemptId: tokenSchema,
  seed: tokenSchema,
  parentDigest: sha256Schema,
  targetMetricId: tokenSchema,
  /** Something to reach for. It decides nothing. */
  stretchTarget: z.number().nullable(),
  metrics: z.array(
    z.strictObject({
      id,
      unit,
      direction,
      limit,
      /** The parent's aggregate over the development cases. Null when nobody measured it. */
      parentValue: z.number().nullable()
    })
  ),
  constraints: z.array(tokenSchema),
  allowedChanges: z.array(allowedChangeSchema),
  protectedPaths: z.array(artifactPathSchema),
  /** Why this lane's earlier attempts were turned down. */
  earlierOutcomes: z.array(
    z.strictObject({ code: tokenSchema, subject: z.string().max(1024).nullable() })
  ),
  deadlineAt: epochMsSchema
})

export type WorkerBrief = z.infer<typeof workerBriefSchema>

const OUTCOMES = new Set([
  'duplicate_candidate',
  'change_not_allowed',
  'protected_path_changed',
  'protected_input_changed',
  'capability_requested'
])
const RULE_OUTCOMES = new Set([
  'limit_failed',
  'limit_unknown',
  'constraint_failed',
  'constraint_unknown'
])

function earlierOutcomes(objective: SearchObjective, state: SearchState, attemptId: string) {
  const attempts = attemptsInOrder(state)
  const own = state.attempts[attemptId]
  const rules = new Set([...objective.constraints, ...objective.metrics.map(({ id }) => id)])
  const outcomes = new Map<string, { code: string; subject: string | null }>()
  for (const attempt of attempts) {
    if (attempt.laneId !== own.laneId || attempt.laneOrdinal >= own.laneOrdinal) {
      continue
    }
    for (const { code, subject } of attempt.reasons) {
      if (OUTCOMES.has(code)) {
        outcomes.set(code, { code, subject: null })
      } else if (RULE_OUTCOMES.has(code) && subject !== null && rules.has(subject)) {
        outcomes.set(`${code}:${subject}`, { code, subject })
      }
    }
  }
  return [...outcomes.values()]
}

/** Built field by field: nothing reaches a worker unless it is named here. */
export function workerBrief(
  objective: SearchObjective,
  state: SearchState,
  attemptId: string
): WorkerBrief | null {
  const attempt = findAttempt(state, attemptId)
  if (!attempt) {
    return null
  }
  const parent = attempt.parentAttemptId && findAttempt(state, attempt.parentAttemptId)
  const measurements = ((parent && parent.score) || state.baselineScore).result.measurements
  return {
    version: 1,
    attemptId,
    seed: attempt.seed,
    parentDigest: attempt.parentDigest,
    targetMetricId: searchTarget(objective).id,
    stretchTarget: attempt.stretchTarget,
    metrics: objective.metrics.map(({ id, unit, direction, limit }) => ({
      id,
      unit,
      direction,
      limit,
      parentValue: Object.hasOwn(measurements, id) ? measurements[id].value : null
    })),
    constraints: [...objective.constraints],
    allowedChanges: objective.allowedChanges.map(({ kind, path }) => ({ kind, path })),
    protectedPaths: [...objective.protectedPaths],
    earlierOutcomes: earlierOutcomes(objective, state, attemptId),
    deadlineAt: objective.limits.deadlineAt
  }
}
