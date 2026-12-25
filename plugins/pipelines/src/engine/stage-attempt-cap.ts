import type { PipelineStage } from '../domain/pipeline-schema'
import type { StageRunState } from './run-state'

/** Failed checks a stage may use up before the owner is asked. */
export function stageAttemptCap(stage: PipelineStage, state: StageRunState): number {
  return (stage.gate.kind === 'evidence' ? stage.gate.attempts : 3) + state.extraAttempts
}
