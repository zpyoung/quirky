import type { ScopeEvent } from '../contracts/workstreams-scope-v1'
import { stageUsesHandoffs } from '../domain/stage-sides'
import { reportKey } from './reviewer-report-id'
import type { PipelineRunRecord, StageRunState, StageSessionBinding } from './run-state'

/** A session that names a start older than the newest one can't change the stage any more. */
export function wasReplaced(state: StageRunState | undefined, handoffId?: string): boolean {
  const newest = state?.startingHandoff
  if (handoffId === undefined || !newest) {
    return false
  }
  return newest.reportKey ? newest.reportKey !== reportKey(handoffId) : newest.id !== handoffId
}

/** The agent of a start that is still unanswered named it, so that agent is at work. */
export function provesUnansweredStart(
  state: StageRunState | undefined,
  handoffId: string | undefined
): boolean {
  return (
    state?.startingHandoff?.unanswered === true &&
    handoffId !== undefined &&
    !wasReplaced(state, handoffId)
  )
}

/** Notes that a session of the current stage ended, so a stage with a handoff can replace it. */
export function endedStageSession(
  run: PipelineRunRecord,
  event: Extract<ScopeEvent, { kind: 'scope.worker.ended' }>
): boolean {
  const stage = run.definition.stages.find(({ id }) => id === run.currentStageId)
  const state = stage && stageUsesHandoffs(stage) ? run.stages[stage.id] : undefined
  const { sessionId, at, outcome } = event
  const isIt = (known: StageSessionBinding) => known.sessionId === sessionId
  const session = state?.sessions.find(isIt)
  if (
    state?.startingHandoff?.unanswered &&
    !Object.values(run.stages).some(({ sessions }) => sessions.some(isIt))
  ) {
    ;(state.startingHandoff.ended ??= []).push({ sessionId, at, outcome })
    return true
  }
  if (!session || session.endedAt !== null) {
    return false
  }
  session.endedAt = at
  session.outcome = outcome
  return true
}
