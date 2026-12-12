import type {
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import { isReviewFixSession } from './review-stage-fix-sessions'

function isTaskGraphSession(
  stage: PipelineStage,
  state: StageRunState,
  sessionId: string
): boolean {
  const graph = state.taskGraph
  if (stage.kind !== 'task-graph' || !graph) {
    return false
  }
  return (
    Object.values(graph.records).some((record) => record.sessionId === sessionId) ||
    graph.checkpoints.some((checkpoint) =>
      checkpoint.round?.fixPackets.some((packet) => packet.record.sessionId === sessionId)
    )
  )
}

/** Whether a stage session is a task, checkpoint-fix or review-fix worker the stage audits. */
export function isScopedWorkerSession(
  stage: PipelineStage,
  state: StageRunState,
  sessionId: string
): boolean {
  return isTaskGraphSession(stage, state, sessionId) || isReviewFixSession(stage, state, sessionId)
}

const INTERRUPTED_BY_RESTART = 'Interrupted by host restart (interrupted-by-restart).'

export function isKindStage(stage: PipelineStage): boolean {
  return stage.kind === 'task-graph' || stage.kind === 'review'
}

/** A gate that was still running when the host stopped can never finish, so it counts as a check error. */
export function markInterruptedGates(state: StageRunState): boolean {
  const gates = [
    ...(state.taskGraph?.gates ?? []),
    ...(state.review?.gates ?? []),
    state.review?.entryGate
  ]
  let changed = false
  for (const gate of gates) {
    if (gate?.result === 'running') {
      gate.result = 'check-error'
      gate.outputTail = INTERRUPTED_BY_RESTART
      changed = true
    }
  }
  return changed
}
