import { z } from 'zod'
import { allowedChangeSchema, artifactPathSchema } from './artifact-changes'
import { canonicalDigest } from './canonical-digest'
import {
  actorSchema,
  candidateRefSchema,
  cohortKey,
  configurationDigest,
  decisionReason,
  epochMsSchema,
  metricDefinitionSchema,
  revisionRefSchema,
  sha256Schema,
  taskCohortSchema,
  tokenSchema,
  type DecisionReason
} from './evidence-records'

const wholeAmount = z.number().int().positive()

export const searchObjectiveSchema = z.strictObject({
  version: z.literal(1),
  id: tokenSchema,
  revision: wholeAmount,
  proposalId: tokenSchema,
  author: actorSchema,
  baseline: candidateRefSchema,
  cohort: taskCohortSchema,
  dataset: revisionRefSchema,
  /** Digest of the development cases alone, so a changed holdout can't change what a search sees. */
  developmentDigest: sha256Schema,
  scoring: revisionRefSchema,
  environment: sha256Schema,
  targetMetricId: tokenSchema,
  /** The search may stop once this is supported. Null means it runs to another stopping rule. */
  targetValue: z.number().nullable(),
  metrics: z.array(metricDefinitionSchema).min(1).max(16),
  constraints: z.array(tokenSchema).min(1).max(32),
  minimumUnits: wholeAmount,
  allowedChanges: z.array(allowedChangeSchema).min(1).max(32),
  protectedPaths: z.array(artifactPathSchema).max(64),
  /** Permissions, acceptance criteria, evaluator and the like, by name. None may change. */
  protectedInputs: z.record(tokenSchema, sha256Schema),
  limits: z.strictObject({
    costMicros: wholeAmount,
    activeMs: wholeAmount,
    attempts: wholeAmount.max(10_000),
    deadlineAt: epochMsSchema
  }),
  stopAfterAttemptsWithoutProgress: wholeAmount,
  shortlistLimit: wholeAmount.max(8)
})

/** Written before anyone sees a validation result. Its candidates can't change afterwards. */
export const shortlistFreezeSchema = z.strictObject({
  version: z.literal(1),
  id: tokenSchema,
  searchId: tokenSchema,
  objectiveDigest: sha256Schema,
  cohort: taskCohortSchema,
  candidates: z.array(candidateRefSchema).min(1).max(8),
  frozenAt: epochMsSchema
})

export type SearchObjective = z.infer<typeof searchObjectiveSchema>
export type ShortlistFreeze = z.infer<typeof shortlistFreezeSchema>

export function searchObjectiveDigest(objective: SearchObjective): string {
  return canonicalDigest('search-objective', objective)
}

export function shortlistFreezeDigest(shortlist: ShortlistFreeze): string {
  return canonicalDigest('shortlist-freeze', shortlist)
}

export function isShortlisted(shortlist: ShortlistFreeze, candidateDigest: string): boolean {
  return shortlist.candidates.some(
    ({ configuration }) => configurationDigest(configuration) === candidateDigest
  )
}

/** What the schema can't see: contradictions, and goals no result could settle. */
export function objectiveProblems(objective: SearchObjective, now: number): DecisionReason[] {
  const { metrics, constraints, targetMetricId, targetValue, allowedChanges } = objective
  const target = metrics.find(({ id }) => id === targetMetricId)
  const problems: DecisionReason[] = []
  const report = (isProblem: boolean, code: string, subject: string | null = null): void => {
    if (isProblem) {
      problems.push(decisionReason(code, subject))
    }
  }
  report(new Set(metrics.map(({ id }) => id)).size !== metrics.length, 'metric_repeated')
  report(new Set(constraints).size !== constraints.length, 'constraint_repeated')
  report(cohortKey(objective.cohort) === null, 'cohort_unknown')
  report(objective.limits.deadlineAt <= now, 'deadline_passed')
  report(Object.keys(objective.protectedInputs).length === 0, 'protected_inputs_missing')
  report(
    !metrics.some(
      ({ id, category, limit }) =>
        category === 'quality' && (limit !== null || id === targetMetricId)
    ),
    'quality_floor_missing'
  )
  report(target === undefined, 'target_metric_unknown', targetMetricId)
  if (target && targetValue !== null) {
    const { range, limit, direction } = target
    report(
      range !== null && (targetValue < range.min || targetValue > range.max),
      'target_unreachable',
      target.id
    )
    report(
      limit !== null && (direction === 'maximize' ? targetValue < limit : targetValue > limit),
      'target_conflicts_with_limit',
      target.id
    )
  }
  for (const { path } of allowedChanges) {
    report(
      objective.protectedPaths.some((entry) => path === entry || path.startsWith(`${entry}/`)),
      'allowed_change_is_protected',
      path
    )
  }
  return problems
}
