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
  const session =
    stage && stageUsesHandoffs(stage)
      ? run.stages[stage.id]?.sessions.find(({ sessionId }) => sessionId === event.sessionId)
      : undefined
  if (!session || session.endedAt !== null) {
    return false
  }
  session.endedAt = event.at
  session.outcome = event.outcome
  return true
}
