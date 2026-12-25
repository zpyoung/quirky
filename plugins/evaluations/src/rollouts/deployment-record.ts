import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  actorSchema,
  candidateRefSchema,
  cohortKey,
  configurationDigest,
  configurationRefSchema,
  decisionReason,
  epochMsSchema,
  metricDefinitionSchema,
  MIXED_COHORT_VALUE,
  revisionRefSchema,
  sha256Schema,
  taskCohortSchema,
  tokenSchema,
  type DecisionReason,
  type TaskCohort
} from '../evidence/evidence-records'

const wholeAmount = z.number().int().positive()

/** One candidate for one cohort. It never changes; approvals and assignments point to its digest. */
export const deploymentSchema = z.strictObject({
  version: z.literal(1),
  id: tokenSchema,
  proposalId: tokenSchema,
  origin: z.enum(['direct', 'search']),
  cohort: taskCohortSchema,
  candidate: candidateRefSchema,
  parent: z.strictObject({ digest: sha256Schema, capabilities: z.array(tokenSchema).max(64) }),
  /** What a rollback restores: the approved definition together with its context policy. */
  prior: configurationRefSchema,
  /** Everyone who proposed, searched for or refereed the candidate. None of them may approve it. */
  authors: z.array(actorSchema).min(1).max(64),
  scoring: revisionRefSchema,
  metrics: z.array(metricDefinitionSchema).min(1).max(16),
  constraints: z.array(tokenSchema).min(1).max(32),
  exposure: z.strictObject({
    permille: wholeAmount.max(500),
    maximumRuns: wholeAmount,
    endsAt: epochMsSchema
  }),
  limits: z.strictObject({
    costMicros: wholeAmount,
    activeMs: wholeAmount.nullable(),
    concurrency: wholeAmount.nullable()
  }),
  salt: tokenSchema,
  minimumUnitsPerArm: wholeAmount,
  shadow: z.enum(['required', 'not-applicable']),
  /** New tasks join the trial only this long after it starts. */
  observationWindowMs: wholeAmount,
  /** An outcome observed earlier than this after its assignment is provisional. */
  followUpMs: z.number().int().nonnegative(),
  confidence: z.number().min(0.8).max(0.999),
  stopRules: z.strictObject({
    missingEvidenceRuns: wholeAmount,
    /** How long after the follow-up an outcome may still arrive before it counts as missing. */
    evidenceGraceMs: wholeAmount,
    providers: sha256Schema
  }),
  /** Signals beyond `constraints` whose confirmed failure stops the trial. A run may omit them. */
  rollbackTriggers: z.array(tokenSchema).max(32)
})

export const deploymentPhaseSchema = z.enum([
  'draft',
  'shadow',
  'starting-limited',
  'limited',
  'promoting',
  'promoted',
  'rolling-back',
  'rolled-back',
  'stopped',
  'cancelled'
])

/** Stored by the execution owner. One trial field, so two trials can't share a cohort. */
export const selectionStateSchema = z.strictObject({
  version: z.literal(1),
  cohortKey: sha256Schema,
  revision: z.number().int().nonnegative(),
  active: configurationRefSchema,
  trialDeploymentId: tokenSchema.nullable()
})

export type Deployment = z.infer<typeof deploymentSchema>
export type DeploymentPhase = z.infer<typeof deploymentPhaseSchema>
export type SelectionState = z.infer<typeof selectionStateSchema>

export function deploymentDigest(deployment: Deployment): string {
  return canonicalDigest('deployment', deployment)
}

export function isSpecificCohort(cohort: TaskCohort): boolean {
  return (
    cohortKey(cohort) !== null &&
    cohort.taskClass !== MIXED_COHORT_VALUE &&
    cohort.risk !== MIXED_COHORT_VALUE
  )
}

export function trialDuration({ observationWindowMs, followUpMs, stopRules }: Deployment): number {
  return observationWindowMs + followUpMs + stopRules.evidenceGraceMs
}

/** Contradictions the schema can't see. */
export function deploymentProblems(deployment: Deployment): DecisionReason[] {
  const { metrics, constraints, candidate, parent, prior } = deployment
  const candidateDigest = configurationDigest(candidate.configuration)
  const checks: [boolean, string, string | null][] = [
    [new Set(metrics.map(({ id }) => id)).size !== metrics.length, 'metric_repeated', null],
    [new Set(constraints).size !== constraints.length, 'constraint_repeated', null],
    [!metrics.some(({ category }) => category === 'quality'), 'quality_metric_missing', null],
    ...metrics
      .filter(
        ({ category, range, tolerance }) =>
          category === 'quality' && range !== null && tolerance >= range.max - range.min
      )
      .map(({ id }): [boolean, string, string] => [true, 'quality_margin_too_wide', id]),
    [!isSpecificCohort(deployment.cohort), 'cohort_not_specific', null],
    [
      deployment.exposure.maximumRuns < deployment.minimumUnitsPerArm,
      'exposure_below_minimum_units',
      null
    ],
    [candidateDigest === parent.digest, 'candidate_unchanged', candidateDigest],
    [candidate.parentDigest !== parent.digest, 'parent_mismatch', candidate.parentDigest],
    [configurationDigest(prior) !== parent.digest, 'rollback_target_is_not_parent', null]
  ]
  return checks.flatMap(([isProblem, code, subject]) =>
    isProblem ? [decisionReason(code, subject)] : []
  )
}
