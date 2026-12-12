import type { TaskGraphRunState } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type {
  PipelineStage,
  StageAdvanceResult,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { PipelineRuntimeContext } from './pipeline-context'
import { isReviewClean, REVIEW_NOT_CLEAN_REASON } from './review-stage-exit'
import { fileDegradedReviewApproval, runReviewOpen } from './stage-kind-open'
import { scheduleTaskGraphPass } from './stage-kind-runtime'
import { openCheckpoints } from './task-graph-model'
import { allTasksDone } from './task-graph-readiness'

export const TASK_GRAPH_INCOMPLETE_REASON = 'task_graph_incomplete'

/** `gate-failed` has no reason field, so the reason code leads the summary, as gate reasons do. */
function refusal(workstream: Workstream, reason: string, detail: string): StageAdvanceResult {
  return {
    outcome: 'gate-failed',
    workstream,
    gateResults: [
      {
        memberKey: workstream.home.workspaceKey,
        hostId: workstream.ownerHostId,
        status: 'failed',
        summary: `${reason}: ${detail}`,
        outputTail: null
      }
    ]
  }
}

/** Every live task is done and no checkpoint is open: the scheduler's final step is what runs next. */
function isTaskGraphDone(graph: TaskGraphRunState | null | undefined): graph is TaskGraphRunState {
  return !!graph && allTasksDone(graph) && openCheckpoints(graph).length === 0
}

/**
 * Every live member has a final gate that passed at its integration head. A member with no head
 * (a folder member) never has one, so its stage can only pass through the scheduler's final step.
 */
function hasFinalGatesPassed(graph: TaskGraphRunState): boolean {
  return [
    ...new Set(
      graph.tasks
        .filter((task) => graph.records[task.id]?.status !== 'dropped')
        .map((task) => task.memberKey)
    )
  ].every((memberKey) => {
    const head = graph.integrationHeadByMember[memberKey]
    return (
      head !== undefined &&
      graph.gates.some(
        (gate) =>
          gate.kind === 'final' &&
          gate.memberKey === memberKey &&
          gate.head === head &&
          gate.result === 'passed'
      )
    )
  })
}

/**
 * Decides `requestAdvance` for the new stage kinds: null lets the standard orchestrator-gate path
 * pass the stage, any other result is what the orchestrator gets back. Standard stages return null.
 */
export async function resolveStageKindAdvance(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  stage: PipelineStage,
  state: StageRunState
): Promise<StageAdvanceResult | null> {
  if (stage.kind === 'task-graph') {
    const graph = state.taskGraph
    if (state.status === 'open' && isTaskGraphDone(graph)) {
      if (hasFinalGatesPassed(graph)) {
        return null
      }
      // the final step writes the handoff outputs and passes the stage itself
      scheduleTaskGraphPass(ctx, workstream.id, stage.id)
    }
    return refusal(
      workstream,
      TASK_GRAPH_INCOMPLETE_REASON,
      state.taskGraph?.tasks.length
        ? 'the scheduler has not passed the final gate; it advances the stage itself'
        : 'no task graph has been submitted'
    )
  }
  if (stage.kind !== 'review') {
    return null
  }
  if (!state.review) {
    return fileDegradedReviewApproval(ctx, workstream.id, stage)
  }
  if (state.review.rounds.length === 0) {
    await runReviewOpen(ctx, workstream.id, stage.id)
  }
  const current = ctx.deps.workstreams.get(workstream.id).workstream
  return isReviewClean(current, stage.id)
    ? null
    : refusal(
        current,
        REVIEW_NOT_CLEAN_REASON,
        'the review has open findings or an unsettled round'
      )
}
