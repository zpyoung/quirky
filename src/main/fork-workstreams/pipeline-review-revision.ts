import type {
  StageRunState,
  StageVerdict
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'

export function reviewerRevisionApproved(
  workstream: Workstream,
  runId: string,
  stageId: string,
  round: number
): boolean {
  return (workstream.decisions ?? []).some(
    (decision) =>
      decision.stage?.kind === 'round-cap' &&
      decision.stage.pipelineRunId === runId &&
      decision.stage.stageId === stageId &&
      decision.stage.round === round &&
      decision.state === 'settled' &&
      decision.settlement?.by === 'user' &&
      decision.settlement.optionId === 'more-rounds'
  )
}

export function unapprovedReviewerFailure(
  workstream: Workstream,
  runId: string,
  state: StageRunState
): StageVerdict | undefined {
  const seen = new Set<string>()
  return state.verdicts.findLast((verdict) => {
    if (seen.has(verdict.memberKey)) {
      return false
    }
    seen.add(verdict.memberKey)
    return (
      verdict.status === 'fail' &&
      !reviewerRevisionApproved(workstream, runId, state.stageId, verdict.round)
    )
  })
}
