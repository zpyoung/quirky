import type { EvaluationsDb } from '../store/evaluations-db'
import { RunObservations } from '../store/run-observations'
import { WorkEvidenceStore } from '../work-evidence/work-evidence-store'
import { observeProject } from './observation-source'
import type { AnalysisSnapshot } from './run-observation'
import {
  mergeTraceIntoPipeline,
  traceObservationsFromRecords,
  type TraceCohortJoin
} from './trace-observations'

/**
 * The one scoped snapshot analyze, draft and the weekly look all read: pipeline observations
 * with joined trace signals merged in, revalidated against the records still held now. A
 * session that joins to more than one pipeline task is ambiguous and joins to none.
 */
export function scopedSnapshot(
  db: EvaluationsDb,
  project: string,
  now: number
): AnalysisSnapshot | null {
  const pipeline = observeProject(db, project, now)
  if (pipeline === null) {
    return null
  }
  const joinsBySession = new Map<string, Map<string, TraceCohortJoin>>()
  const runs = new RunObservations(db)
  for (const observation of pipeline.observations) {
    for (const stage of runs.stages(project, observation.runId)) {
      for (const { sessionId } of stage.sessions) {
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
    const [taskId, join] = [...joins.entries()][0] ?? []
    if (taskId !== undefined && join !== undefined) {
      uniqueTaskOfSession.set(sessionId, taskId)
      cohortBySession.set(sessionId, join)
    }
  }
  const traced = traceObservationsFromRecords(new WorkEvidenceStore(db, project).records(), {
    projectKey: project,
    asOf: now,
    cohortOf: (sessionId) => (sessionId === null ? null : (cohortBySession.get(sessionId) ?? null))
  })
  return mergeTraceIntoPipeline(pipeline, traced, uniqueTaskOfSession)
}
