import type { PipelineDefinition, PipelineStage, StageHandoff } from './pipeline-schema'

export type StageSide = 'work' | 'check' | 'fix'

/** The part of a stage that says who does this side of it, and how. */
export function stageSide(stage: PipelineStage, side: StageSide) {
  if (stage.rounds?.mode === 'check-then-fix') {
    return stage.rounds[side === 'fix' ? 'fix' : 'check']
  }
  return stage.rounds?.mode === 'single-agent' ? stage.rounds.agent : stage
}

/** Undefined unless the pipeline opted in, which leaves new sessions as they always were. */
export function stageHandoff(stage: PipelineStage, side: StageSide): StageHandoff | undefined {
  return stageSide(stage, side).handoff ?? stage.handoff
}

/** The side that changes the work, as opposed to judging it. */
export function authorSide(stage: PipelineStage): 'work' | 'fix' {
  return stage.rounds?.mode === 'check-then-fix' ? 'fix' : 'work'
}

export function stageUsesHandoffs(stage: PipelineStage): boolean {
  return stageHandoff(stage, 'check') !== undefined || stageHandoff(stage, 'fix') !== undefined
}

export function pipelineUsesHandoffs(definition: PipelineDefinition): boolean {
  return definition.stages.some(stageUsesHandoffs)
}
