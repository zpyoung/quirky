import type { TraceAttemptFacts } from '@quirky/plugin-sdk/trace-patterns'
import {
  TRACE_ALTERNATING_FAILURES,
  TRACE_PATTERNS,
  TRACE_REPEATED_FAILURE
} from '@quirky/plugin-sdk/trace-patterns'
import type { ConfigurationRef, TaskCohort } from '../evidence/evidence-records'
import { tokenSchema } from '../evidence/evidence-records'
import { canonicalDigest } from '../evidence/canonical-digest'
import type { HeldRecord } from '../work-evidence/work-evidence-store'
import {
  analysisSnapshotSchema,
  type AnalysisSnapshot,
  type PatternSignal,
  type RunObservation
} from './run-observation'

export { TRACE_ALTERNATING_FAILURES, TRACE_PATTERNS, TRACE_REPEATED_FAILURE }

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
  /** Sessions a pipeline observation already covers stay with that source, never double-counted. */
  coveredSessions?: ReadonlySet<string>
  /** Collection ids a trace may never surface. Counted, never named in the snapshot. */
  withheldCollections?: ReadonlySet<string>
}

export type TraceRecordGaps = {
  withheldAttempts: number
  droppedAttempts: number
  ambiguousModels: number
}

const SOURCE_ID = 'pi-bolt.traces'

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
  { projectKey, asOf, cohortOf, coveredSessions, withheldCollections }: TraceRecordOptions
): { snapshot: AnalysisSnapshot; gaps: TraceRecordGaps } {
  const gaps: TraceRecordGaps = { withheldAttempts: 0, droppedAttempts: 0, ambiguousModels: 0 }
  const observations: RunObservation[] = []
  for (const record of records) {
    const sessionId = record.run.sessionId
    if (sessionId !== null && coveredSessions?.has(sessionId)) {
      continue
    }
    if (withheldCollections?.has(record.id)) {
      gaps.withheldAttempts += record.attempts.filter(
        (attempt) => 'facts' in attempt.trace && attempt.trace.facts !== undefined
      ).length
      continue
    }
    const joined = cohortOf?.(sessionId) ?? null
    const cohort: TaskCohort = joined?.cohort ?? {
      projectKey,
      taskClass: null,
      risk: null
    }
    const configurations = new Map(record.configurations.map((entry) => [entry.id, entry]))
    record.attempts.forEach((attempt, index) => {
      const { trace } = attempt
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
      observations.push({
        observationId: `trace_observation_${canonicalDigest('trace-observation', [
          projectKey,
          record.id,
          attempt.id,
          facts.signals,
          facts.startedAt,
          facts.outcome
        ]).slice(0, 40)}`,
        runId: tokenOrDigest('trace_run', `${projectKey}:${record.id}:${attempt.id}`),
        taskId: tokenOrDigest('trace_task', `${projectKey}:${record.id}`),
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
  return { snapshot, gaps }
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
