export type WorkflowPipelineStage = {
  id: string
  name?: string
  gate: { kind: string; check?: string; [key: string]: unknown }
  [key: string]: unknown
}

export type WorkflowPipelineDefinition = {
  id: string
  name: string
  description: string
  defaultFor: string[]
  stages: WorkflowPipelineStage[]
}

export type WorkflowPipelineLibraryEntry = {
  id: string
  valid: boolean
  definition: WorkflowPipelineDefinition | null
  [key: string]: unknown
}

export function oneOffPipelineBlock(
  entry: WorkflowPipelineLibraryEntry,
  folder: boolean
): 'invalid' | 'needs-git' | null {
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
  definition: WorkflowPipelineDefinition | null
): string {
  if (block === 'invalid') {
    return 'Fix this pipeline in Settings › Pipelines'
  }
  return definition?.stages.some(
    ({ gate }) => gate.kind === 'evidence' && gate.check === 'fails-at-base-passes-now'
  )
    ? 'needs git (base-commit check)'
    : 'needs git (draft PR gate)'
}
