import type { ScopeEvent } from '../contracts/workstreams-scope-v1'
import { stageUsesHandoffs } from '../domain/stage-sides'
import { reportKey } from './reviewer-report-id'
import type { PipelineRunRecord, StageRunState } from './run-state'

/** A session that names a start older than the newest one can't change the stage any more. */
export function wasReplaced(state: StageRunState | undefined, handoffId?: string): boolean {
  const newest = state?.startingHandoff
  if (handoffId === undefined || !newest) {
    return false
  }
  return newest.reportKey ? newest.reportKey !== reportKey(handoffId) : newest.id !== handoffId
}

/** Notes that a session of the current stage ended, so a stage with a handoff can replace it. */
export function endedStageSession(
  run: PipelineRunRecord,
  event: Extract<ScopeEvent, { kind: 'scope.worker.ended' }>
): boolean {
  const stage = run.definition.stages.find(({ id }) => id === run.currentStageId)
  const state = stage && stageUsesHandoffs(stage) ? run.stages[stage.id] : undefined
  const session = state?.sessions.find(({ sessionId }) => sessionId === event.sessionId)
  const end = { endedAt: event.at, outcome: event.outcome }
  if (session) {
    if (session.endedAt !== null) {
      return false
    }
    Object.assign(session, end)
    return true
  }
  const starting = state?.startingHandoff
  if (!starting?.unanswered) {
    return false
  }
  starting.unmatchedEnds = [
    ...(starting.unmatchedEnds ?? []),
    { sessionId: event.sessionId, ...end }
  ]
  return true
}
