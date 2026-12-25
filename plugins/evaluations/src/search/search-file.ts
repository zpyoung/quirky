import { z } from 'zod'
import { caseFactsSchema } from '../dataset/evaluation-case'
import { allowedChangeSchema, artifactPathSchema } from '../evidence/artifact-changes'
import { canonicalDigest, type JsonValue } from '../evidence/canonical-digest'
import {
  actorSchema,
  configurationDigest,
  decisionReason,
  type CandidateRef,
  type DecisionReason,
  type RevisionRef
} from '../evidence/evidence-records'
import type { SearchObjective } from '../evidence/search-objective'
import {
  HIDDEN_TEST_SCORING,
  malformedFields,
  MEASURABLE,
  planText,
  statedCondition
} from '../experiments/recorded-plan'
import type { DigestArtifact } from './draft-validation'
import type { SearchPolicy } from './search-policy'

const DAY_MS = 86_400_000
/** People work for days, and nobody reports how long. The deadline ends the search instead. */
const LONGEST_WORK_MS = 366 * DAY_MS
const NO_TIME_LIMIT = 1_000_000_000_000_000
/** What a draft cost is unknown. Held as this much, it never looks free or complete. */
const UNKNOWN_DRAFT_COST = 1

const positive = z.number().int().positive()
const metricId = z.enum(['hidden-tests-passed', 'cost', 'time'])
const { taskClass, risk } = caseFactsSchema.shape

export const searchFileSchema = z.strictObject({
  format: z.literal('quirky.search'),
  version: z.literal(1),
  name: planText(200),
  question: planText(2000),
  author: actorSchema,
  taskClass,
  risk,
  /** The setup in use, as the JSON that each draft changes. */
  baseline: z.strictObject({ name: planText(100), artifact: z.json() }),
  allowedChanges: z.array(allowedChangeSchema).min(1).max(32),
  protectedPaths: z.array(artifactPathSchema).max(64).default([]),
  /** The search may stop once `value` is supported. */
  target: z.strictObject({ metric: metricId, value: z.number().nullable().default(null) }),
  metrics: z
    .array(
      z.strictObject({
        id: metricId,
        tolerance: z.number().nonnegative(),
        limit: z.number().nullable().default(null)
      })
    )
    .min(1)
    .max(3),
  constraints: z
    .array(z.string().regex(/^(?:clean-controls-pass|check:[a-z0-9][a-z0-9-]{0,63})$/))
    .min(1)
    .max(32),
  repetitions: positive.max(20),
  confidence: z.number().min(0.8).max(0.999).default(0.95),
  minimumUnits: positive,
  limits: z.strictObject({
    /** For the attempts of all drafts. What the baseline and the drafting cost isn't in it. */
    costMicros: positive,
    attemptCostMicros: positive,
    drafts: positive.max(199),
    days: positive.max(365)
  }),
  trialTimeoutMs: positive,
  stopAfterDraftsWithoutProgress: positive,
  shortlistLimit: positive.max(8),
  sharedSettings: planText(2000),
  environment: planText(500),
  providers: planText(500),
  seed: planText(200)
})

const draftFileSchema = z.strictObject({
  format: z.literal('quirky.search-draft'),
  version: z.literal(1),
  name: planText(100),
  artifact: z.json()
})

export const DRAFT_TEMPLATE = {
  format: 'quirky.search-draft',
  version: 1,
  name: '',
  artifact: null
} satisfies z.infer<typeof draftFileSchema>

export type SearchFile = z.infer<typeof searchFileSchema>
export type DraftFile = z.infer<typeof draftFileSchema>
type Parsed<File> = { ok: true; file: File } | { ok: false; reasons: DecisionReason[] }

function parseFile<File>(schema: z.ZodType<File>, value: unknown, code: string): Parsed<File> {
  const parsed = schema.safeParse(value)
  return parsed.success
    ? { ok: true, file: parsed.data }
    : {
        ok: false,
        reasons: malformedFields(parsed.error).map((field) => decisionReason(code, field))
      }
}

export const parseSearchFile = (value: unknown): Parsed<SearchFile> =>
  parseFile(searchFileSchema, value, 'search_file_malformed')

export const parseDraftFile = (value: unknown): Parsed<DraftFile> =>
  parseFile(draftFileSchema, value, 'draft_file_malformed')

/** As in a recorded experiment, so a candidate of the shortlist can be named there. */
export const digestArtifact: DigestArtifact = (artifact) => ({
  definition: canonicalDigest('setup', artifact),
  contextPolicy: null
})

const configurationOf = (id: string, artifact: JsonValue): CandidateRef['configuration'] => ({
  definition: { id, revision: 1, digest: digestArtifact(artifact).definition },
  contextPolicy: null
})

/** What the dataset calls the baseline. */
export const baselineSubject = ({ baseline }: SearchFile): string =>
  configurationDigest(configurationOf('baseline', baseline.artifact))

export const draftCandidate = (
  file: SearchFile,
  attemptId: string,
  artifact: JsonValue
): CandidateRef => ({
  id: attemptId,
  configuration: configurationOf(attemptId, artifact),
  parentDigest: baselineSubject(file),
  capabilities: []
})

/** Measured again for every draft, so a changed dataset or rule can't slip in with one. */
export function protectedInputs(
  { sharedSettings, constraints }: SearchFile,
  dataset: RevisionRef
): Record<string, string> {
  return {
    dataset: dataset.digest,
    scoring: canonicalDigest('scoring-rules', [HIDDEN_TEST_SCORING.digest, constraints]),
    'shared-settings': canonicalDigest('shared-settings', sharedSettings)
  }
}

export function searchObjective(
  file: SearchFile,
  about: { searchId: string; projectKey: string; dataset: RevisionRef; startedAt: number }
): SearchObjective {
  const { searchId, projectKey, dataset, startedAt } = about
  const { limits, target } = file
  return {
    version: 1,
    id: searchId,
    revision: 1,
    // No proposal asked for it: a person did.
    proposalId: searchId,
    author: file.author,
    baseline: {
      id: 'baseline',
      configuration: configurationOf('baseline', file.baseline.artifact),
      parentDigest: baselineSubject(file),
      capabilities: []
    },
    cohort: { projectKey, taskClass: file.taskClass, risk: file.risk },
    dataset,
    developmentDigest: dataset.digest,
    scoring: HIDDEN_TEST_SCORING,
    environment: searchEnvironment(file),
    targetMetricId: target.metric,
    targetValue: target.value,
    metrics: file.metrics.map(({ id, tolerance, limit }) => ({
      ...MEASURABLE[id],
      id,
      tolerance,
      limit
    })),
    constraints: file.constraints,
    minimumUnits: file.minimumUnits,
    allowedChanges: file.allowedChanges,
    protectedPaths: file.protectedPaths,
    protectedInputs: protectedInputs(file, dataset),
    limits: {
      costMicros: limits.costMicros,
      activeMs: NO_TIME_LIMIT,
      attempts: limits.drafts,
      deadlineAt: startedAt + limits.days * DAY_MS
    },
    stopAfterAttemptsWithoutProgress: file.stopAfterDraftsWithoutProgress,
    shortlistLimit: file.shortlistLimit
  }
}

function searchEnvironment({ environment, providers }: SearchFile): string {
  return canonicalDigest('search-environment', [
    statedCondition('environment', environment),
    statedCondition('providers', providers)
  ])
}

/** `attempts` is how many a check of one draft takes. */
export function searchPolicy(file: SearchFile, attempts: number): SearchPolicy {
  return {
    workers: 1,
    lineage: 'independent',
    justification: null,
    models: ['person'],
    seed: canonicalDigest('search-file-seed', file.seed),
    stretchTargets: [],
    leaseMs: LONGEST_WORK_MS,
    draftBound: { costMicros: UNKNOWN_DRAFT_COST, activeMs: LONGEST_WORK_MS },
    scoreBound: {
      costMicros: file.limits.attemptCostMicros * attempts,
      activeMs: LONGEST_WORK_MS
    },
    bounds: 'estimate',
    hardLimits: []
  }
}
