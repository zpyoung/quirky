import type {
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'

/** Whether a stage session is a fix packet worker of a Review round that the fix driver audits. */
export function isReviewFixSession(
  stage: PipelineStage,
  state: StageRunState,
  sessionId: string
): boolean {
  if (stage.kind !== 'review' || !state.review) {
    return false
  }
  return state.review.rounds.some((round) =>
    round.fixPackets.some((packet) => packet.record.sessionId === sessionId)
  )
}
