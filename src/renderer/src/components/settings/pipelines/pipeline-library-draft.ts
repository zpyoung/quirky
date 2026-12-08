import {
  parsePipelineYaml,
  validatePipelineDefinition,
  validatePipelineLibrary
} from '../../../../../shared/fork-workstreams/pipeline-yaml'
import { DEFAULT_STAGE_LIMITS } from '../../../../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  PipelineDefinition,
  PipelineLibraryEntry,
  PipelineStage,
  PipelineValidationIssue
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'

export type PipelineEditorMode = 'form' | 'yaml'

export function fileNameForEntry(entry: PipelineLibraryEntry): string {
  const normalized = entry.filePath.replace(/\\/g, '/')
  const lastSlash = normalized.lastIndexOf('/')
  return (lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1)) || `${entry.id}.yaml`
}

export function formatIssueLine(
  issue: PipelineValidationIssue,
  stages: readonly PipelineStage[]
): string {
  if (issue.stageId) {
    const idx = stages.findIndex((stage) => stage.id === issue.stageId)
    const stageName = idx !== -1 ? stages[idx].name || issue.stageId : issue.stageId
    const stageLabel = idx !== -1 ? `Stage ${idx + 1} · ${stageName}` : stageName
    return `${stageLabel} · ${issue.tab ?? 'stage'}: ${issue.message}`
  }
  return `${issue.tab ?? 'meta'}: ${issue.message}`
}

export function uniqueStageId(base: string, existing: readonly PipelineStage[]): string {
  const used = new Set(existing.map((stage) => stage.id))
  if (!used.has(base)) {
    return base
  }
  let suffix = 2
  while (used.has(`${base}-${suffix}`)) {
    suffix += 1
  }
  return `${base}-${suffix}`
}

export function createEmptyStage(existing: readonly PipelineStage[]): PipelineStage {
  let index = existing.length + 1
  let candidate = `stage-${index}`
  const used = new Set(existing.map((stage) => stage.id))
  while (used.has(candidate)) {
    index += 1
    candidate = `stage-${index}`
  }
  return {
    id: candidate,
    name: `Stage ${index}`,
    skill: null,
    prompt: 'Describe what this stage should do.',
    interactive: false,
    cast: null,
    continueSession: false,
    gate: { kind: 'orchestrator' },
    rounds: null,
    inputs: [],
    outputs: [],
    handoffTemplate: null,
    handoffApproval: false,
    skipConditions: [],
    required: false,
    limits: { ...DEFAULT_STAGE_LIMITS }
  }
}

export function evaluatePipelineLibraryDraft({
  entries,
  activeEntry,
  draftYaml,
  draftDef,
  editorMode
}: {
  entries: PipelineLibraryEntry[]
  activeEntry: PipelineLibraryEntry | null
  draftYaml: string
  draftDef: PipelineDefinition | null
  editorMode: PipelineEditorMode
}): {
  entries: PipelineLibraryEntry[]
  activeIssues: PipelineValidationIssue[]
} {
  if (!activeEntry) {
    return { entries, activeIssues: [] }
  }
  const yamlParsed = parsePipelineYaml(activeEntry.id, draftYaml)
  let baseIssues: PipelineValidationIssue[]
  if ((editorMode === 'form' && draftDef) || (draftDef && yamlParsed.issues.length > 0)) {
    const domainIssues = validatePipelineDefinition(draftDef)
    const structuralIssues = yamlParsed.issues.filter((yamlIssue) => {
      if (yamlIssue.code === 'yaml_syntax' || yamlIssue.code === 'yaml_not_mapping') {
        return true
      }
      return !domainIssues.some(
        (d) =>
          d.stageId === yamlIssue.stageId && d.tab === yamlIssue.tab && d.field === yamlIssue.field
      )
    })
    baseIssues = [...domainIssues, ...structuralIssues]
  } else {
    baseIssues = yamlParsed.issues
  }
  const simulated = entries.map((entry) =>
    entry.id === activeEntry.id
      ? {
          ...entry,
          rawYaml: draftYaml,
          definition: draftDef,
          valid: baseIssues.length === 0,
          issues: baseIssues
        }
      : entry
  )
  const validatedLibrary = validatePipelineLibrary(simulated)
  const evaluatedActive = validatedLibrary.find((entry) => entry.id === activeEntry.id)
  return { entries: validatedLibrary, activeIssues: evaluatedActive?.issues ?? baseIssues }
}
