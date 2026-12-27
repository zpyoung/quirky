import type { EvaluationsDb } from '../store/evaluations-db'
import { RunObservations } from '../store/run-observations'
import { WorkEvidenceStore } from '../work-evidence/work-evidence-store'
import { observeProject } from './observation-source'
import { taskKeyOf, type AnalysisSnapshot } from './run-observation'
import {
  hiddenRunIdsOf,
  NO_LINEAGE,
  withheldTraceCollections,
  type LineageIds
} from './trace-lineage'
import {
  mergeTraceIntoPipeline,
  traceObservationsFromRecords,
  type TraceCohortJoin
} from './trace-observations'

/**
 * The one scoped snapshot analyze, draft and the weekly look all read: pipeline observations
 * with joined trace signals merged in, revalidated against the records still held now. A
 * session that joins to more than one pipeline task or run is ambiguous and joins to none.
 * Trace collections without live lineage are withheld before they can join or stand alone,
 * and a task with a hidden-linked run is dropped whole with its source marked partial.
 */
export function scopedSnapshot(
  db: EvaluationsDb,
  project: string,
  now: number,
  lineage: LineageIds = NO_LINEAGE
): AnalysisSnapshot | null {
  const observed = observeProject(db, project, now)
  if (observed === null) {
    return null
  }
  const hiddenRuns = hiddenRunIdsOf(lineage)
  const hiddenTasks = new Set<string>()
  for (const entry of observed.observations) {
    if (hiddenRuns.has(entry.runId)) {
      hiddenTasks.add(taskKeyOf(entry))
    }
  }
  const pipeline =
    hiddenTasks.size === 0
      ? observed
      : {
          ...observed,
          observations: observed.observations.filter((entry) => !hiddenTasks.has(taskKeyOf(entry))),
          sources: observed.sources.map((source) =>
            source.id === 'pipelines.runs' ? { ...source, coverage: 'partial' as const } : source
          )
        }
  const blockedRuns = new Set<string>()
  for (const entry of observed.observations) {
    if (hiddenTasks.has(taskKeyOf(entry))) {
      blockedRuns.add(entry.runId)
    }
  }
  const joinsBySession = new Map<string, Map<string, TraceCohortJoin>>()
  const runs = new RunObservations(db)
  const runsOfSession = new Map<string, Set<string>>()
  for (const observation of observed.observations) {
    for (const stage of runs.stages(project, observation.runId)) {
      for (const { sessionId } of stage.sessions) {
        const sessionRuns = runsOfSession.get(sessionId) ?? new Set<string>()
        sessionRuns.add(observation.runId)
        runsOfSession.set(sessionId, sessionRuns)
        const joins = joinsBySession.get(sessionId) ?? new Map<string, TraceCohortJoin>()
        if (!joins.has(observation.taskId)) {
          joins.set(observation.taskId, {
            cohort: observation.cohort,
            familyId: observation.familyId,
            inputRevision: observation.inputRevision
          })
        }
        joinsBySession.set(sessionId, joins)
      }
    }
  }
  const uniqueTaskOfSession = new Map<string, string>()
  const cohortBySession = new Map<string, TraceCohortJoin>()
  for (const [sessionId, joins] of joinsBySession) {
    if (joins.size !== 1) {
      continue
    }
    const [taskId] = [...joins.entries()][0] ?? []
    if (taskId !== undefined) {
      uniqueTaskOfSession.set(sessionId, taskId)
    }
  }
  const joinableTaskOfSession = new Map<string, string>()
  const uniqueRunOfSession = new Map<string, string>()
  for (const [sessionId, taskId] of uniqueTaskOfSession) {
    const sessionRuns = runsOfSession.get(sessionId)
    const [runId] = sessionRuns ?? []
    if (sessionRuns?.size === 1 && runId !== undefined) {
      uniqueRunOfSession.set(sessionId, runId)
      joinableTaskOfSession.set(sessionId, taskId)
      const join = joinsBySession.get(sessionId)?.get(taskId)
      if (join !== undefined) {
        cohortBySession.set(sessionId, join)
      }
    }
  }
  const records = new WorkEvidenceStore(db, project).records()
  const withheldCollections = withheldTraceCollections(
    records,
    uniqueRunOfSession,
    lineage,
    blockedRuns
  )
  const traced = traceObservationsFromRecords(records, {
    projectKey: project,
    asOf: now,
    withheldCollections,
    cohortOf: (sessionId) => (sessionId === null ? null : (cohortBySession.get(sessionId) ?? null))
  })
  return mergeTraceIntoPipeline(pipeline, traced, joinableTaskOfSession)
}
