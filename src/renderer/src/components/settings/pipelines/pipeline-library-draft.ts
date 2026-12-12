import {
  parsePipelineYaml,
  validatePipelineDefinition,
  validatePipelineLibrary
} from '../../../../../shared/fork-workstreams/pipeline-yaml'
import { DEFAULT_STAGE_LIMITS } from '../../../../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  LensSpec,
  ReviewStageConfig,
  TaskGraphStageConfig
} from '../../../../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type {
  PipelineDefinition,
  PipelineLibraryEntry,
  PipelineStage,
  PipelineValidationIssue
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'

export type PipelineEditorMode = 'form' | 'yaml'

export type AddStageKind = 'standard' | 'task-graph' | 'review' | 'sdd-preset'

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

const SDD_LENS_DEFAULTS = [
  { id: 'correctness', name: 'Correctness', idPrefix: 'C' },
  { id: 'spec-compliance', name: 'Spec compliance', idPrefix: 'S' },
  { id: 'security', name: 'Security', idPrefix: 'X' }
] as const

export function createSddLenses(): LensSpec[] {
  return SDD_LENS_DEFAULTS.map((lens) => ({
    id: lens.id,
    name: lens.name,
    skill: 'adversarial-review',
    prompt: `lens: ${lens.id}, depth: deep`,
    cast: { primary: { kind: 'rule', rule: 'different-family' }, fallbacks: [] },
    idPrefix: lens.idPrefix
  }))
}

function createTaskGraphConfig(): TaskGraphStageConfig {
  return {
    width: 4,
    requireGraphApproval: false,
    implementerCast: null,
    gate: {
      build: null,
      targetedTest: null,
      testGlob: null,
      fullSuite: { command: 'pnpm test', ci: null, timeoutSeconds: 1800 },
      mergeGateCi: null,
      timeoutSeconds: 600
    },
    checkpoints: { enabled: true, maxOpen: 2, lenses: createSddLenses() }
  }
}

function createReviewConfig(): ReviewStageConfig {
  return {
    lenses: createSddLenses(),
    threshold: 'LOW',
    roundCap: 5,
    closureRounds: true,
    entryGate: { command: 'pnpm test', ci: null, timeoutSeconds: 1800 },
    fixers: { cast: null, width: 4 }
  }
}

export function createStageOfKind(
  kind: 'task-graph' | 'review',
  existing: readonly PipelineStage[]
): PipelineStage {
  const base = createEmptyStage(existing)
  const isTaskGraph = kind === 'task-graph'
  return {
    ...base,
    id: uniqueStageId(isTaskGraph ? 'implement' : 'review', existing),
    name: isTaskGraph ? 'Implement' : 'Review',
    prompt: isTaskGraph ? 'Implement the approved task graph.' : 'Review the implemented changes.',
    kind,
    taskGraph: isTaskGraph ? createTaskGraphConfig() : null,
    review: isTaskGraph ? null : createReviewConfig()
  }
}

export function createSddPresetStages(existing: readonly PipelineStage[]): PipelineStage[] {
  const taskGraph = createStageOfKind('task-graph', existing)
  taskGraph.outputs = [{ key: 'taskContracts', path: 'task-contracts.json' }]
  const review = createStageOfKind('review', [...existing, taskGraph])
  review.inputs = [{ stageId: taskGraph.id, output: 'taskContracts' }]
  return [taskGraph, review]
}

export function insertStagesAfter(
  stages: readonly PipelineStage[],
  index: number,
  added: readonly PipelineStage[]
): PipelineStage[] {
  const insertAt = index !== -1 ? index + 1 : stages.length
  return [...stages.slice(0, insertAt), ...added, ...stages.slice(insertAt)]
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
