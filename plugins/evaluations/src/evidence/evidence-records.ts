import { z } from 'zod'
import type { MetricDefinition } from '@quirky/plugin-sdk/objective-comparison'
import { canonicalDigest } from './canonical-digest'

export const tokenSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/)
export const epochMsSchema = z.number().int().nonnegative()

export const revisionRefSchema = z.strictObject({
  id: tokenSchema,
  revision: z.number().int().positive(),
  digest: sha256Schema
})

/** What one run is pinned to. A null context policy means the definition's own behaviour applies. */
export const configurationRefSchema = z.strictObject({
  definition: revisionRefSchema,
  contextPolicy: revisionRefSchema.nullable()
})

export const candidateRefSchema = z.strictObject({
  id: tokenSchema,
  configuration: configurationRefSchema,
  /** `configurationDigest` of the approved configuration this was derived from. */
  parentDigest: sha256Schema,
  capabilities: z.array(tokenSchema).max(64)
})

/** Null is unknown and joins no cohort. `mixed` marks evidence that spans several values. */
export const taskCohortSchema = z.strictObject({
  /** A repository or a folder workspace. */
  projectKey: z.string().min(1).max(512),
  taskClass: tokenSchema.nullable(),
  risk: tokenSchema.nullable()
})

export const MIXED_COHORT_VALUE = 'mixed'

/** Unit of money. A trial's cost in this unit always comes from the ledger, never from a report. */
export const COST_UNIT = 'usd-micros'

/** How complete a report is. `partial` can still grow. */
export const evidenceQualitySchema = z.enum(['reported', 'estimated', 'partial', 'unavailable'])

export const measuredValueSchema = z.strictObject({
  value: z.number().nullable(),
  quality: evidenceQualitySchema
})

export const partitionSchema = z.enum(['development', 'validation', 'holdout', 'live'])

export const evidenceRefSchema = z.strictObject({
  id: tokenSchema,
  digest: sha256Schema.nullable(),
  quality: evidenceQualitySchema,
  /** Null when nobody recorded it. A run admitted to a dataset takes that case's partition. */
  partition: partitionSchema.nullable(),
  nature: z.enum(['measured', 'simulated']),
  origin: z.enum(['independent', 'manual', 'worker-claim']),
  observedAt: epochMsSchema
})

/** Everything two results must share to be compared. A null digest means unrecorded. */
export const evidenceBasisSchema = z.strictObject({
  cohort: taskCohortSchema,
  dataset: revisionRefSchema.nullable(),
  partition: partitionSchema,
  scoring: revisionRefSchema,
  environment: sha256Schema.nullable(),
  providers: sha256Schema.nullable(),
  resourceLimits: sha256Schema.nullable()
})

export const metricDefinitionSchema = z
  .strictObject({
    id: tokenSchema,
    unit: tokenSchema,
    direction: z.enum(['maximize', 'minimize']),
    /** Largest difference that still counts as a tie, and so the non-inferiority margin. */
    tolerance: z.number().nonnegative(),
    limit: z.number().nullable(),
    category: z.enum(['quality', 'cost', 'latency', 'effort']),
    /** Smallest and largest possible value per case. Null when the metric has no fixed ceiling. */
    range: z.strictObject({ min: z.number(), max: z.number() }).nullable()
  })
  .refine(({ range }) => range === null || range.min < range.max, 'range_empty')
  .refine(({ category, range }) => category !== 'quality' || range !== null, 'quality_needs_range')
  .refine(
    ({ limit, range }) =>
      limit === null || range === null || (range.min <= limit && limit <= range.max),
    'limit_outside_range'
  )

export const measurementSchema = z.strictObject({
  value: z.number().nullable(),
  unit: tokenSchema,
  uncertainty: z
    .strictObject({ low: z.number().nullable(), high: z.number().nullable() })
    .nullable(),
  samples: z.number().int().nonnegative().nullable(),
  reason: tokenSchema.nullable(),
  evidence: z.array(z.strictObject({ id: tokenSchema, digest: sha256Schema.nullable() })).max(16)
})

export const actorSchema = z.strictObject({
  kind: z.enum(['user', 'agent', 'plugin']),
  id: z.string().min(1).max(256)
})

export const decisionReasonSchema = z.strictObject({
  code: tokenSchema,
  subject: z.string().max(1024).nullable(),
  evidenceIds: z.array(tokenSchema)
})

export type RevisionRef = z.infer<typeof revisionRefSchema>
export type ConfigurationRef = z.infer<typeof configurationRefSchema>
export type CandidateRef = z.infer<typeof candidateRefSchema>
export type TaskCohort = z.infer<typeof taskCohortSchema>
export type EvidenceRef = z.infer<typeof evidenceRefSchema>
export type EvidenceBasis = z.infer<typeof evidenceBasisSchema>
export type EvaluationMetric = z.infer<typeof metricDefinitionSchema>
export type Measurement = z.infer<typeof measurementSchema>
export type Actor = z.infer<typeof actorSchema>
export type DecisionReason = z.infer<typeof decisionReasonSchema>

/** Content only: equal artifacts match whatever they are called or numbered. */
export function configurationDigest({ definition, contextPolicy }: ConfigurationRef): string {
  return canonicalDigest('configuration', [definition.digest, contextPolicy?.digest ?? null])
}

/** Null when the task class or risk is unknown. */
export function cohortKey(cohort: TaskCohort): string | null {
  return cohort.taskClass === null || cohort.risk === null
    ? null
    : canonicalDigest('cohort', cohort)
}

/** The SDK's `basis`: an unrecorded value stays null, so the result is not comparable. */
export function comparisonBasis(basis: EvidenceBasis): Record<string, string | null> {
  return {
    cohort: cohortKey(basis.cohort),
    dataset: basis.dataset?.digest ?? (basis.partition === 'live' ? 'none' : null),
    partition: basis.partition,
    scoring: basis.scoring.digest,
    environment: basis.environment,
    providers: basis.providers,
    resourceLimits: basis.resourceLimits
  }
}

export function toSdkMetric(metric: EvaluationMetric): MetricDefinition {
  const { id, unit, direction, tolerance, limit } = metric
  return { id, unit, direction, tolerance, limit }
}

/** The SDK takes a value without a recorded spread as exact. Compared through this, it supports nothing. */
export function withUnknownSpread(
  measurements: Readonly<Record<string, Measurement>>
): Record<string, Measurement> {
  return Object.fromEntries(
    Object.entries(measurements).map(([id, measurement]) => [
      id,
      measurement.value !== null && measurement.uncertainty === null
        ? { ...measurement, uncertainty: { low: null, high: null } }
        : measurement
    ])
  )
}

export function isCompleteQuality(
  quality: z.infer<typeof evidenceQualitySchema> | 'none'
): boolean {
  return quality === 'reported' || quality === 'estimated'
}

/** Whether a proposer, search worker or referee may see it. An unrecorded partition may be sealed. */
export function isVisibleToProposers({ partition }: Pick<EvidenceRef, 'partition'>): boolean {
  return partition === 'development' || partition === 'live'
}

export function isSameActor(left: Actor, right: Actor): boolean {
  return left.kind === right.kind && left.id === right.id
}

export function decisionReason(
  code: string,
  subject: string | null = null,
  evidenceIds: readonly string[] = []
): DecisionReason {
  return { code, subject, evidenceIds: [...evidenceIds] }
}
