import type { TraceAttemptFacts } from '@quirky/plugin-sdk/trace-patterns'
import {
  TRACE_ALTERNATING_FAILURES,
  TRACE_EVICTION_RECOVERY,
  TRACE_PATTERNS,
  TRACE_REPEATED_FAILURE,
  TRACE_REPEATED_TOOL_FAILURE
} from '@quirky/plugin-sdk/trace-patterns'
import type { ConfigurationRef, TaskCohort } from '../evidence/evidence-records'
import { tokenSchema } from '../evidence/evidence-records'
import { canonicalDigest } from '../evidence/canonical-digest'
import type { HeldRecord } from '../work-evidence/work-evidence-store'
import {
  analysisSnapshotSchema,
  hasCompleteSources,
  type AnalysisSnapshot,
  type PatternRef,
  type PatternSignal,
  type RunObservation
} from './run-observation'

export {
  TRACE_ALTERNATING_FAILURES,
  TRACE_EVICTION_RECOVERY,
  TRACE_PATTERNS,
  TRACE_REPEATED_FAILURE,
  TRACE_REPEATED_TOOL_FAILURE
}

/** The cohort and family a pipeline run already recorded for this chat session, when it did. */
export type TraceCohortJoin = {
  cohort: TaskCohort
  familyId: string | null
  /** The pipeline revision this chat ran under, when the join knows it. */
  inputRevision?: ConfigurationRef | null
}

export type TraceRecordOptions = {
  projectKey: string
  asOf: number
  /** Session to its pipeline cohort. A session absent here keeps an unknown cohort. */
  cohortOf?: (sessionId: string | null) => TraceCohortJoin | null
  /** Real trace collection ids a trace may never surface. Counted, never named in the snapshot. */
  withheldCollections?: ReadonlySet<string>
}

export type TraceRecordGaps = {
  withheldAttempts: number
  droppedAttempts: number
  ambiguousModels: number
}

const SOURCE_ID = 'pi-bolt.traces'
const TRACE_IDS: ReadonlySet<string> = new Set(TRACE_PATTERNS.map(({ id }) => id))

export const isTracePattern = ({ id }: Pick<PatternRef, 'id'>): boolean => TRACE_IDS.has(id)

/** A partial trace feed blocks only trace patterns. What pipelines recorded stands on its own. */
export const hasCompletePipelineSources = (snapshot: AnalysisSnapshot): boolean =>
  hasCompleteSources({
    ...snapshot,
    sources: snapshot.sources.filter(({ id }) => id !== SOURCE_ID)
  })

function tokenOrNull(value: string | null | undefined): string | null {
  return value !== null && value !== undefined && tokenSchema.safeParse(value).success
    ? value
    : null
}

function tokenOrDigest(kind: string, value: string): string {
  return tokenSchema.safeParse(value).success
    ? value
    : `${kind}_${canonicalDigest(kind, value).slice(0, 40)}`
}

function signalsOf(facts: Pick<TraceAttemptFacts, 'signals'>): PatternSignal[] {
  return facts.signals.map((signal) => ({
    pattern: { id: signal.pattern.id, version: signal.pattern.version },
    presence: signal.presence,
    actionableAt: signal.actionableAt,
    costAfterMicros: signal.costAfterMicros,
    timeAfterMs: signal.timeAfterMs,
    intervention: tokenOrNull(signal.intervention)
  }))
}

/**
 * The trace source of the proposal workflow, from the work records the host already imported
 * under the trace grant. Facts were derived host-side from the granted events; this adapter only
 * maps them onto the shared observation contract. A missing fact drops the attempt and marks the
 * source partial, never absent.
 */
export function traceObservationsFromRecords(
  records: readonly HeldRecord[],
  { projectKey, asOf, cohortOf, withheldCollections }: TraceRecordOptions
): {
  snapshot: AnalysisSnapshot
  gaps: TraceRecordGaps
  /** Observation id to the chat session its facts came from, for the pipeline join. */
  sessions: ReadonlyMap<string, string>
} {
  const gaps: TraceRecordGaps = { withheldAttempts: 0, droppedAttempts: 0, ambiguousModels: 0 }
  const observations: RunObservation[] = []
  const sessions = new Map<string, string>()
  for (const record of records) {
    const sessionId = record.run.sessionId
    const joined = cohortOf?.(sessionId) ?? null
    const cohort: TaskCohort = joined?.cohort ?? {
      projectKey,
      taskClass: null,
      risk: null
    }
    const configurations = new Map(record.configurations.map((entry) => [entry.id, entry]))
    record.attempts.forEach((attempt, index) => {
      const { trace } = attempt
      if (
        'facts' in trace &&
        trace.facts !== undefined &&
        withheldCollections?.has(trace.collection)
      ) {
        gaps.withheldAttempts += 1
        return
      }
      if (!('facts' in trace) || trace.facts === undefined || trace.facts.startedAt > asOf) {
        gaps.droppedAttempts += 1
        return
      }
      const { facts } = trace
      const configuration =
        typeof attempt.configuration === 'string'
          ? configurations.get(attempt.configuration)
          : undefined
      if (facts.modelAmbiguous) {
        gaps.ambiguousModels += 1
      }
      const observationId = `trace_observation_${canonicalDigest('trace-observation', [
        projectKey,
        record.id,
        attempt.id,
        facts.signals,
        facts.startedAt,
        facts.outcome
      ]).slice(0, 40)}`
      observations.push({
        observationId,
        runId: tokenOrDigest('trace-run', `${projectKey}:${record.id}:${attempt.id}`),
        taskId: tokenOrDigest('trace-task', `${projectKey}:${record.id}`),
        familyId: tokenOrNull(joined?.familyId),
        attempt: index + 1,
        cohort,
        inputRevision: joined?.inputRevision ?? null,
        component: tokenOrNull(configuration?.harness),
        complexity: null,
        model: tokenOrNull(facts.model),
        toolVersion: tokenOrNull(configuration?.engineVersion),
        harnessRevision: tokenOrNull(configuration?.version),
        startedAt: facts.startedAt,
        endedAt: facts.endedAt,
        outcome: { status: facts.outcome.status, observedAt: facts.outcome.at },
        signals: signalsOf(facts),
        cost: facts.cost,
        durationMs: facts.durationMs,
        humanMs: null,
        coverage: facts.isComplete ? 'complete' : 'partial',
        evidence: {
          id: `trace_evidence_${canonicalDigest('trace-evidence', [projectKey, record.id, attempt.id]).slice(0, 40)}`,
          digest: null,
          quality: facts.isComplete ? 'reported' : 'partial',
          partition: 'live',
          nature: 'measured',
          origin: 'independent',
          observedAt: facts.endedAt ?? facts.startedAt
        }
      })
      if (sessionId !== null) {
        sessions.set(observationId, sessionId)
      }
    })
  }
  observations.sort(
    (left, right) =>
      left.startedAt - right.startedAt ||
      (left.observationId < right.observationId
        ? -1
        : left.observationId > right.observationId
          ? 1
          : 0)
  )
  const hasGaps = Object.values(gaps).some((count) => count > 0)
  const snapshot = analysisSnapshotSchema.parse({
    version: 1,
    asOf,
    observations,
    sources: [{ id: SOURCE_ID, coverage: records.length > 0 && !hasGaps ? 'complete' : 'partial' }]
  })
  return { snapshot, gaps, sessions }
}

/** Pipeline runs keep precedence for their sessions; trace attempts only add what they do not cover. */
export function mergeAnalysisSnapshots(
  pipeline: AnalysisSnapshot,
  trace: AnalysisSnapshot
): AnalysisSnapshot {
  return analysisSnapshotSchema.parse({
    version: 1,
    asOf: Math.max(pipeline.asOf, trace.asOf),
    observations: [...pipeline.observations, ...trace.observations],
    sources: [...pipeline.sources, ...trace.sources],
    ...(pipeline.familyGrouping ? { familyGrouping: pipeline.familyGrouping } : {})
  })
}

function combineSignal(left: PatternSignal, right: PatternSignal): PatternSignal {
  if (left.presence !== right.presence) {
    return {
      pattern: left.pattern,
      presence: 'unknown',
      actionableAt: null,
      costAfterMicros: null,
      timeAfterMs: null,
      intervention: null
    }
  }
  if (left.presence !== 'present') {
    return left
  }
  const keyOf = (signal: PatternSignal): string =>
    `${signal.actionableAt ?? Number.MAX_SAFE_INTEGER}:${signal.intervention ?? ''}`
  return keyOf(left) <= keyOf(right) ? left : right
}

function mergeSignals(
  existing: readonly PatternSignal[],
  incoming: readonly PatternSignal[]
): PatternSignal[] {
  const byPattern = new Map<string, PatternSignal>(
    existing.map((signal) => [`${signal.pattern.id}@${signal.pattern.version}`, signal] as const)
  )
  for (const signal of incoming) {
    const key = `${signal.pattern.id}@${signal.pattern.version}`
    const held = byPattern.get(key)
    byPattern.set(key, held === undefined ? signal : combineSignal(held, signal))
  }
  return [...byPattern.values()].sort((left, right) =>
    left.pattern.id < right.pattern.id
      ? -1
      : left.pattern.id > right.pattern.id
        ? 1
        : left.pattern.version - right.pattern.version
  )
}

function overlaps(left: RunObservation, right: RunObservation): boolean {
  return (
    left.startedAt <= (right.endedAt ?? right.startedAt) &&
    right.startedAt <= (left.endedAt ?? left.startedAt)
  )
}

/**
 * Merges trace signals into the pipeline observation of the same task attempt when the chat
 * session joins to exactly one pipeline task and the attempts overlap in time. Ambiguous joins
 * never pick a task arbitrarily: those trace observations stay standalone with an unknown
 * cohort. Denominators never duplicate because a merged trace attempt adds no attempt of its own.
 */
export function mergeTraceIntoPipeline(
  pipeline: AnalysisSnapshot,
  traced: { snapshot: AnalysisSnapshot; sessions: ReadonlyMap<string, string> },
  uniqueTaskOfSession: ReadonlyMap<string, string>
): AnalysisSnapshot {
  const keyOf = (projectKey: string, taskId: string, attempt: number): string =>
    `${projectKey}:${taskId}:${attempt}`
  const byKey = new Map(
    pipeline.observations.map(
      (observation) =>
        [
          keyOf(observation.cohort.projectKey, observation.taskId, observation.attempt),
          observation
        ] as const
    )
  )
  const merged = new Map(
    pipeline.observations.map((observation) => [observation.observationId, observation])
  )
  const standalone: RunObservation[] = []
  for (const traceObservation of traced.snapshot.observations) {
    const sessionId = traced.sessions.get(traceObservation.observationId)
    const taskId = sessionId === undefined ? undefined : uniqueTaskOfSession.get(sessionId)
    const target =
      taskId === undefined
        ? undefined
        : byKey.get(keyOf(traceObservation.cohort.projectKey, taskId, traceObservation.attempt))
    if (target === undefined || !overlaps(traceObservation, target)) {
      standalone.push(traceObservation)
      continue
    }
    merged.set(target.observationId, {
      ...target,
      signals: mergeSignals(target.signals, traceObservation.signals)
    })
  }
  const observations = [...merged.values(), ...standalone].sort(
    (left, right) =>
      left.startedAt - right.startedAt ||
      (left.observationId < right.observationId
        ? -1
        : left.observationId > right.observationId
          ? 1
          : 0)
  )
  return analysisSnapshotSchema.parse({
    version: 1,
    asOf: Math.max(pipeline.asOf, traced.snapshot.asOf),
    observations,
    // No trace observations means no trace source: pipeline-only snapshots stay exactly as they were.
    sources:
      traced.snapshot.observations.length === 0
        ? pipeline.sources
        : [...pipeline.sources, ...traced.snapshot.sources],
    ...(pipeline.familyGrouping ? { familyGrouping: pipeline.familyGrouping } : {})
  })
}
