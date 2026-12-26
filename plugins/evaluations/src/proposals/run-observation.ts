import { z } from 'zod'
import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  configurationDigest,
  configurationRefSchema,
  epochMsSchema,
  evidenceQualitySchema,
  evidenceRefSchema,
  isVisibleToProposers,
  sha256Schema,
  taskCohortSchema,
  tokenSchema
} from '../evidence/evidence-records'

const amount = z.number().int().nonnegative()

export const patternRefSchema = z.strictObject({
  id: tokenSchema,
  version: z.number().int().positive()
})

/** A pattern without a signal of the same version is unknown, not absent. */
const patternSignalSchema = z.strictObject({
  pattern: patternRefSchema,
  presence: z.enum(['present', 'absent', 'unknown']),
  /** When someone could first have acted on it. */
  actionableAt: epochMsSchema.nullable(),
  costAfterMicros: amount.nullable(),
  timeAfterMs: amount.nullable(),
  intervention: tokenSchema.nullable()
})

/** One attempt at one task. Attempts are numbered from 1 within the task. */
const runObservationSchema = z.strictObject({
  observationId: tokenSchema,
  runId: tokenSchema,
  taskId: tokenSchema,
  familyId: tokenSchema.nullable(),
  attempt: z.number().int().positive(),
  cohort: taskCohortSchema,
  inputRevision: configurationRefSchema.nullable(),
  component: tokenSchema.nullable(),
  complexity: tokenSchema.nullable(),
  model: tokenSchema.nullable(),
  toolVersion: tokenSchema.nullable(),
  harnessRevision: tokenSchema.nullable(),
  startedAt: epochMsSchema,
  endedAt: epochMsSchema.nullable(),
  outcome: z.strictObject({
    status: z.enum(['succeeded', 'failed', 'pending', 'unknown']),
    observedAt: epochMsSchema.nullable()
  }),
  signals: z.array(patternSignalSchema).max(256),
  cost: z.strictObject({
    micros: amount.nullable(),
    quality: evidenceQualitySchema
  }),
  durationMs: amount.nullable(),
  humanMs: amount.nullable(),
  coverage: z.enum(['complete', 'partial']),
  evidence: evidenceRefSchema
})

export const analysisSnapshotSchema = z.strictObject({
  version: z.literal(1),
  asOf: epochMsSchema,
  observations: z.array(runObservationSchema),
  /** The feeds that were read. A truncated or unread feed is `partial`. */
  sources: z.array(z.strictObject({ id: tokenSchema, coverage: z.enum(['complete', 'partial']) })),
  /**
   * The recorded issue families the observations were grouped by. Absent in snapshots stored
   * before families could be recorded; their digests stay as they were.
   */
  familyGrouping: z
    .strictObject({
      revision: z.number().int().positive(),
      digest: sha256Schema,
      assignedTasks: amount,
      totalTasks: amount
    })
    .optional()
})

/** What a cited run was pinned to, so a later snapshot can show that it changed. */
export const runBasisSchema = z.strictObject({
  observationId: tokenSchema,
  runId: tokenSchema,
  inputRevision: sha256Schema.nullable(),
  model: tokenSchema.nullable(),
  toolVersion: tokenSchema.nullable(),
  harnessRevision: tokenSchema.nullable(),
  /** Digest of the outcome, signals and amounts that the analysis used. */
  measured: sha256Schema
})

export const GROUP_DIMENSIONS = [
  'project',
  'component',
  'taskClass',
  'complexity',
  'risk',
  'model',
  'toolVersion',
  'harnessRevision',
  'inputRevision'
] as const

export type PatternRef = z.infer<typeof patternRefSchema>
export type PatternSignal = z.infer<typeof patternSignalSchema>
export type RunObservation = z.infer<typeof runObservationSchema>
export type AnalysisSnapshot = z.infer<typeof analysisSnapshotSchema>
export type RunBasis = z.infer<typeof runBasisSchema>
export type GroupDimension = (typeof GROUP_DIMENSIONS)[number]
/** Tasks whose first attempt started at or after `from` and before `to`. */
export type ObservationWindow = { from: number; to: number }

/** What is known without any run, which is never that there was none. */
export const nothingObserved = (now: number): AnalysisSnapshot => ({
  version: 1,
  asOf: now,
  observations: [],
  sources: [{ id: 'pipelines.runs', coverage: 'partial' }]
})

export type ExclusionReason =
  | 'sealed_evidence'
  | 'worker_claim'
  | 'simulated_evidence'
  | 'after_snapshot'
  | 'outside_window'
  | 'conflicting_observation'
  | 'duplicate_observation'

export type UsableObservations = {
  usable: RunObservation[]
  /** Attempts that are known to exist, but whose records can't be trusted yet. */
  unsettled: RunObservation[]
  excluded: { observationId: string; reason: ExclusionReason }[]
}

export const taskKeyOf = ({ cohort, taskId }: RunObservation): string =>
  canonicalJson(['task', cohort.projectKey, taskId])

export function inAttemptOrder(left: RunObservation, right: RunObservation): number {
  return left.attempt - right.attempt || left.startedAt - right.startedAt
}

export function inputRevisionDigest({ inputRevision }: RunObservation): string | null {
  return inputRevision === null ? null : configurationDigest(inputRevision)
}

/** Only what was known before the run. */
export function dimensionValue(
  observation: RunObservation,
  dimension: GroupDimension
): string | null {
  switch (dimension) {
    case 'project':
      return observation.cohort.projectKey
    case 'taskClass':
      return observation.cohort.taskClass
    case 'risk':
      return observation.cohort.risk
    case 'inputRevision':
      return inputRevisionDigest(observation)
    default:
      return observation[dimension]
  }
}

export function toRunBasis(observation: RunObservation): RunBasis {
  const { observationId, runId, model, toolVersion, harnessRevision } = observation
  const { taskId, familyId, attempt, cohort, outcome, signals } = observation
  const { cost, durationMs, humanMs, coverage } = observation
  return {
    observationId,
    runId,
    inputRevision: inputRevisionDigest(observation),
    model,
    toolVersion,
    harnessRevision,
    measured: canonicalDigest('run-measured', [
      [taskId, familyId, attempt, cohort, outcome, signals],
      [cost, durationMs, humanMs, coverage]
    ])
  }
}

export function hasCompleteSources({ sources }: AnalysisSnapshot): boolean {
  return sources.length > 0 && sources.every(({ coverage }) => coverage === 'complete')
}

function isAfter(observation: RunObservation, asOf: number): boolean {
  const { startedAt, endedAt, outcome, evidence } = observation
  return [startedAt, endedAt, outcome.observedAt, evidence.observedAt].some(
    (at) => at !== null && at > asOf
  )
}

/**
 * Sealed runs and the read time are left out, so neither can change what an analysis sees. A run
 * that was open at the read time is marked, because it counts differently once it has settled.
 */
export function snapshotDigest(snapshot: AnalysisSnapshot): string {
  const observations = snapshot.observations
    .filter((entry) => isVisibleToProposers(entry.evidence) && entry.startedAt <= snapshot.asOf)
    .map((entry) => canonicalJson([isAfter(entry, snapshot.asOf) ? 'open' : 'settled', entry]))
    .sort()
  return canonicalDigest('analysis-snapshot', {
    observations: [...new Set(observations)],
    sources: snapshot.sources.map(canonicalJson).sort(),
    // Only when recorded, so snapshots stored before families existed keep their digest.
    ...(snapshot.familyGrouping ? { familyGrouping: snapshot.familyGrouping } : {})
  })
}

function exclusion(observation: RunObservation, asOf: number): ExclusionReason | null {
  const { evidence } = observation
  if (!isVisibleToProposers(evidence)) {
    return 'sealed_evidence'
  }
  if (evidence.nature === 'simulated') {
    return 'simulated_evidence'
  }
  if (isAfter(observation, asOf)) {
    return 'after_snapshot'
  }
  return evidence.origin === 'worker-claim' ? 'worker_claim' : null
}

const identitiesOf = ({ observationId, runId, attempt }: RunObservation): string[] => [
  canonicalJson(['observation', observationId]),
  canonicalJson(['attempt', runId, attempt])
]

/**
 * Only what can change the findings of a window: every attempt of a task seen in it, and any record
 * that contradicts one. Later runs then make no new analysis of a window that has closed.
 */
export function windowSnapshot(
  snapshot: AnalysisSnapshot,
  { from, to }: ObservationWindow
): AnalysisSnapshot {
  const { observations } = snapshot
  const tasks = new Set(
    observations.filter(({ startedAt }) => startedAt >= from && startedAt < to).map(taskKeyOf)
  )
  const identities = new Set(
    observations.filter((entry) => tasks.has(taskKeyOf(entry))).flatMap(identitiesOf)
  )
  return {
    ...snapshot,
    observations: observations.filter((entry) =>
      identitiesOf(entry).some((identity) => identities.has(identity))
    )
  }
}

/** A sealed run is never stored, so no reader of an analysis can meet one. */
export function withoutSealedRuns(snapshot: AnalysisSnapshot): AnalysisSnapshot {
  const { observations } = snapshot
  return {
    ...snapshot,
    observations: observations.filter(({ evidence }) => isVisibleToProposers(evidence))
  }
}

const attemptKeyOf = (observation: RunObservation): string =>
  canonicalJson([taskKeyOf(observation), observation.attempt])

const inStableOrder = (observations: Iterable<RunObservation>): RunObservation[] =>
  [...observations]
    .map((entry) => ({ entry, key: canonicalJson([entry.observationId, entry]) }))
    .sort((left, right) => (left.key < right.key ? -1 : 1))
    .map(({ entry }) => entry)

/** The order of the snapshot doesn't matter. Records that contradict each other all drop out. */
export function usableObservations(
  snapshot: AnalysisSnapshot,
  window: ObservationWindow
): UsableObservations {
  const excluded: UsableObservations['excluded'] = []
  const exclude = ({ observationId }: RunObservation, reason: ExclusionReason): void => {
    excluded.push({ observationId, reason })
  }
  const accepted = new Map<string, RunObservation>()
  const doubtful: RunObservation[] = []
  for (const observation of snapshot.observations) {
    const reason = exclusion(observation, snapshot.asOf)
    const content = canonicalJson(observation)
    if (reason === null && !accepted.has(content)) {
      accepted.set(content, observation)
      continue
    }
    exclude(observation, reason ?? 'duplicate_observation')
    if (
      reason === 'worker_claim' ||
      (reason === 'after_snapshot' && observation.startedAt <= snapshot.asOf)
    ) {
      doubtful.push(observation)
    }
  }
  const uses = new Map<string, number>()
  for (const key of [...accepted.values()].flatMap(identitiesOf)) {
    uses.set(key, (uses.get(key) ?? 0) + 1)
  }
  const consistent: RunObservation[] = []
  for (const record of accepted.values()) {
    if (identitiesOf(record).some((key) => (uses.get(key) ?? 0) > 1)) {
      exclude(record, 'conflicting_observation')
      doubtful.push(record)
    } else {
      consistent.push(record)
    }
  }
  const settled = new Set(consistent.map(attemptKeyOf))
  const unsettled = new Map<string, RunObservation>()
  for (const record of inStableOrder(doubtful)) {
    const key = attemptKeyOf(record)
    if (!settled.has(key) && !unsettled.has(key)) {
      unsettled.set(key, record)
    }
  }
  const starts = new Map<string, RunObservation>()
  for (const record of [...consistent, ...unsettled.values()]) {
    const earlier = starts.get(taskKeyOf(record))
    if (earlier === undefined || inAttemptOrder(record, earlier) < 0) {
      starts.set(taskKeyOf(record), record)
    }
  }
  const isInWindow = (record: RunObservation): boolean => {
    const { startedAt } = starts.get(taskKeyOf(record)) ?? record
    return startedAt >= window.from && startedAt < window.to
  }
  for (const record of consistent) {
    if (!isInWindow(record)) {
      exclude(record, 'outside_window')
    }
  }
  return {
    usable: inStableOrder(consistent.filter(isInWindow)),
    unsettled: [...unsettled.values()].filter(isInWindow),
    excluded
  }
}
