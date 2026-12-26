import { z } from 'zod'
import { PairwiseOutcomeSchema } from './rubric-pairwise'

const TimestampMsSchema = z.number().int().nonnegative()

export const ObservationValueSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pass') }).strict(),
  z.object({ kind: z.literal('fail'), detail: z.string().optional() }).strict(),
  z.object({ kind: z.literal('reading'), value: z.number(), unit: z.string() }).strict(),
  /** Two versions side by side: a preference, never a pass. */
  z.object({ kind: z.literal('comparison'), result: PairwiseOutcomeSchema }).strict(),
  z.object({ kind: z.literal('unknown'), reason: z.string() }).strict()
])
export type ObservationValue = z.infer<typeof ObservationValueSchema>

export const LoopObservationSchema = z
  .object({
    /** Host-assigned and increasing per loop; decisions cite observations by it. */
    seq: z.number().int().min(1),
    /** Observations taken in one pass over the same workspace state share a round. */
    round: z.number().int().min(1),
    at: TimestampMsSchema,
    /** The last settled iteration when the observation was taken; null before the first. */
    iteration: z
      .object({ n: z.number().int().nonnegative(), attempt: z.number().int().nonnegative() })
      .strict()
      .nullable(),
    scope: z.string().min(1),
    objectiveRevision: z.number().int().min(1),
    signalId: z.string().min(1),
    source: z
      .object({ kind: z.enum(['command', 'metric', 'evaluator', 'rubric']), subject: z.string() })
      .strict(),
    /** Identity of the workspace state observed; null when the host could not establish one. */
    input: z.string().nullable(),
    value: ObservationValueSchema,
    reliability: z.enum(['deterministic', 'sampled', 'judged', 'unavailable']),
    evidence: z.array(z.string()),
    outputTail: z.string().nullable()
  })
  .strict()
export type LoopObservation = z.infer<typeof LoopObservationSchema>
export type NewLoopObservation = Omit<LoopObservation, 'seq' | 'round'>

/** Why an evaluator gave no verdict when only another iteration can. Matched in stored rows. */
export const JUDGED_WORKSPACE_CHANGED =
  'the workspace may have changed since the iteration it judges'

/** Starts the reason of an unknown that only a person can settle. Matched in stored rows. */
export const PERSON_NEEDED_PREFIX = 'person_needed:'

export const ProgressVerdictSchema = z.enum([
  'progress',
  'no-material-change',
  'regression',
  'unknown'
])
export type ProgressVerdict = z.infer<typeof ProgressVerdictSchema>

export const ObjectiveReadingSchema = z
  .object({
    value: z.number(),
    unit: z.string(),
    readings: z.number().int().min(1),
    iteration: z.number().int().nonnegative().nullable(),
    input: z.string().nullable(),
    observations: z.array(z.number().int())
  })
  .strict()
export type ObjectiveReading = z.infer<typeof ObjectiveReadingSchema>

/** `failed` was measured and is missing; `unavailable` could not be measured, which proves nothing. */
export const UnmetItemSchema = z
  .object({
    kind: z.enum(['signal', 'requirement', 'constraint', 'target']),
    id: z.string(),
    status: z.enum(['failed', 'unavailable', 'unobserved', 'unclaimed']),
    detail: z.string().optional()
  })
  .strict()
export type UnmetItem = z.infer<typeof UnmetItemSchema>

export function describeUnmet(unmet: readonly Omit<UnmetItem, 'kind'>[]): string {
  return unmet
    .map(({ id, status, detail }) => `${id} ${status}${detail ? ` (${detail})` : ''}`)
    .join('; ')
}

export const ObjectiveExplanationSchema = z
  .object({
    outcome: z.enum([
      'observing',
      'iterating',
      'waiting',
      'item-succeeded',
      'succeeded',
      'capped',
      'best-effort',
      'paused',
      'stopped'
    ]),
    reason: z.string(),
    detail: z.string(),
    objectiveRevision: z.number().int().min(1),
    /** The approved requirement revision the objective carried, when it has one. */
    requirementRevision: z.number().int().min(1).optional(),
    scope: z.string().nullable(),
    progress: ProgressVerdictSchema.nullable(),
    unmet: z.array(UnmetItemSchema),
    baseline: ObjectiveReadingSchema.nullable(),
    current: ObjectiveReadingSchema.nullable(),
    best: ObjectiveReadingSchema.nullable(),
    nextObservationAt: TimestampMsSchema.optional(),
    evidence: z.array(z.number().int())
  })
  .strict()
export type ObjectiveExplanation = z.infer<typeof ObjectiveExplanationSchema>

const NUMBER_LINE = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i

function numberAtPath(json: string, field: string): number | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  for (const key of field.split('.')) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, key)) {
      return null
    }
    value = Object.entries(value).find(([name]) => name === key)?.[1]
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** The number a metric command printed, or null: a reading that is absent is never zero. */
export function parseMetricReading(stdout: string, field: string | undefined): number | null {
  const text = stdout.trim()
  const lastLine = text.split('\n').at(-1)?.trim() ?? ''
  if (field !== undefined) {
    return numberAtPath(lastLine, field) ?? numberAtPath(text, field)
  }
  if (!NUMBER_LINE.test(lastLine)) {
    return null
  }
  const value = Number(lastLine)
  return Number.isFinite(value) ? value : null
}
