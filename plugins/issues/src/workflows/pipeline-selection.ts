export type PipelineStage = {
  gate: { kind: string; check?: string; [key: string]: unknown }
  [key: string]: unknown
}
export type PipelineDefinition = {
  id: string
  name: string
  description: string
  defaultFor: string[]
  stages: PipelineStage[]
}
export type PipelineLibraryEntry = {
  id: string
  valid: boolean
  definition: PipelineDefinition | null
  [key: string]: unknown
}

export const NEW_WORKSTREAM_PIPELINE_REASON = "A new workstream can't run a pipeline"

export function oneOffPipelineBlock(entry: PipelineLibraryEntry, folder: boolean) {
  if (!entry.valid || !entry.definition) {
    return 'invalid'
  }
  if (
    folder &&
    entry.definition.stages.some(
      ({ gate }) =>
        gate.kind === 'evidence' &&
        (gate.check === 'draft-pr-open' || gate.check === 'fails-at-base-passes-now')
    )
  ) {
    return 'needs-git'
  }
  return null
}
export function oneOffPipelineBlockReason(
  block: 'invalid' | 'needs-git',
  definition: PipelineDefinition | null
) {
  if (block === 'invalid') {
    return 'Fix this pipeline in Settings › Pipelines'
  }
  return definition?.stages.some(
    ({ gate }) => gate.kind === 'evidence' && gate.check === 'fails-at-base-passes-now'
  )
    ? 'needs git (base-commit check)'
    : 'needs git (draft PR gate)'
}
