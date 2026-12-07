import {
  Document,
  isMap,
  isNode,
  isScalar,
  isSeq,
  parseDocument,
  type YAMLMap,
  type YAMLSeq
} from 'yaml'
import type { z } from 'zod'
import {
  PIPELINE_ID_REGEX,
  PIPELINE_VALIDATION_TAB_VALUES,
  pipelineDefinitionInputSchema
} from './workstream-pipeline-schema'
import type {
  PipelineDefinition,
  PipelineLibraryEntry,
  PipelineStage,
  PipelineValidationIssue,
  PipelineValidationTab
} from './workstream-pipeline-types'

export function isValidPipelineId(id: string): boolean {
  return PIPELINE_ID_REGEX.test(id)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isValidationTab(value: unknown): value is PipelineValidationTab {
  return (
    typeof value === 'string' &&
    PIPELINE_VALIDATION_TAB_VALUES.some((tab) => tab === value)
  )
}

function tabForStagePathSegment(segment: string | undefined): PipelineValidationTab {
  switch (segment) {
    case 'gate':
      return 'gate'
    case 'rounds':
      return 'rounds'
    case 'inputs':
    case 'outputs':
      return 'io'
    case 'handoffTemplate':
    case 'handoffApproval':
      return 'handoff'
    case 'skipConditions':
    case 'required':
      return 'skip'
    case 'limits':
      return 'limits'
    case undefined:
    default:
      return 'instructions'
  }
}

function mapZodIssue(
  issue: z.core.$ZodIssue,
  rawCandidate: Record<string, unknown>
): PipelineValidationIssue {
  const path = issue.path
  if (path[0] === 'stages' && typeof path[1] === 'number') {
    const rawStages = Array.isArray(rawCandidate.stages) ? rawCandidate.stages : []
    const rawStage = rawStages[path[1]]
    const stageId =
      isPlainRecord(rawStage) && typeof rawStage.id === 'string' ? rawStage.id : undefined
    const section = typeof path[2] === 'string' ? path[2] : undefined
    const lastSegment = path.at(-1)
    const field =
      typeof lastSegment === 'string'
        ? lastSegment
        : typeof section === 'string'
          ? section
          : undefined
    return {
      ...(stageId !== undefined ? { stageId } : {}),
      tab: tabForStagePathSegment(section),
      ...(field !== undefined ? { field } : {}),
      code: issue.code,
      message: issue.message
    }
  }

  const topKey = typeof path[0] === 'string' ? path[0] : undefined
  return {
    tab: isValidationTab(topKey) ? topKey : 'meta',
    ...(topKey !== undefined ? { field: topKey } : {}),
    code: issue.code,
    message: issue.message
  }
}

function hasInstructions(side: { skill: string | null; prompt: string | null } | undefined): boolean {
  return side !== undefined && Boolean(side.skill?.trim() || side.prompt?.trim())
}

function validateStage(
  stage: PipelineStage,
  seenStageIds: Set<string>,
  earlierOutputs: Map<string, Set<string>>,
  issues: PipelineValidationIssue[]
): void {
  const stageId = stage.id
  const push = (
    tab: PipelineValidationTab,
    field: string,
    code: string,
    message: string
  ): void => {
    issues.push({ stageId, tab, field, code, message })
  }

  if (!stageId.trim()) {
    push('instructions', 'id', 'empty_stage_id', 'Stage id must not be empty.')
  } else if (seenStageIds.has(stageId)) {
    push('instructions', 'id', 'duplicate_stage_id', `Duplicate stage id "${stageId}".`)
  } else {
    seenStageIds.add(stageId)
  }

  if (!stage.name.trim()) {
    push('instructions', 'name', 'empty_stage_name', 'Stage name must not be empty.')
  }

  if (!stage.rounds) {
    if (!hasInstructions(stage)) {
      push('instructions', 'skill', 'missing_instructions', 'Stage must specify at least one of skill or prompt.')
    }
  } else {
    const { rounds } = stage
    if (!Number.isInteger(rounds.max) || rounds.max < 1 || rounds.max > 10) {
      push('rounds', 'max', 'invalid_round_max', `rounds.max must be an integer between 1 and 10 (got ${rounds.max}).`)
    }
    if (rounds.mode === 'check-then-fix') {
      if (!hasInstructions(rounds.check) && !hasInstructions(rounds.fix)) {
        push('rounds', 'check', 'missing_round_instructions', 'check-then-fix stage must specify skill or prompt on check or fix.')
      }
    } else if (!hasInstructions(rounds.agent)) {
      push('rounds', 'agent', 'missing_round_instructions', 'single-agent rounds stage must specify skill or prompt on agent.')
    }
  }

  if (stage.gate.kind === 'evidence') {
    if (!stage.rounds && (!Number.isInteger(stage.gate.attempts) || stage.gate.attempts < 1 || stage.gate.attempts > 10)) {
      push('gate', 'attempts', 'invalid_gate_attempts', `attempts must be 1–10 (got ${stage.gate.attempts}).`)
    }
    if (!Number.isInteger(stage.gate.timeoutSeconds) || stage.gate.timeoutSeconds < 1) {
      push('gate', 'timeoutSeconds', 'invalid_gate_timeout', 'timeoutSeconds must be a positive integer.')
    }
    if ((stage.gate.check === 'shell' || stage.gate.check === 'tests-pass') && !stage.gate.command?.trim()) {
      push('gate', 'command', 'missing_gate_command', `Evidence gate "${stage.gate.check}" requires a non-empty command.`)
    }
    if (stage.gate.failedTestPattern !== undefined) {
      try {
        new RegExp(stage.gate.failedTestPattern)
      } catch (error) {
        push('gate', 'failedTestPattern', 'invalid_failed_test_pattern', `Invalid failedTestPattern regex: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  const { limits } = stage
  for (const field of ['softMinutes', 'hardMinutes', 'idleMinutes', 'noProgressMinutes'] as const) {
    if (!Number.isInteger(limits[field]) || limits[field] < 1) {
      push('limits', field, 'invalid_limit', `limits.${field} must be a positive integer.`)
    }
  }
  if (
    Number.isInteger(limits.softMinutes) &&
    Number.isInteger(limits.hardMinutes) &&
    limits.softMinutes >= 1 &&
    limits.hardMinutes >= 1 &&
    limits.softMinutes >= limits.hardMinutes
  ) {
    push('limits', 'softMinutes', 'invalid_limit_order', 'limits.softMinutes must be strictly less than limits.hardMinutes.')
  }
  if (!Number.isInteger(limits.relaunches) || limits.relaunches < 0 || limits.relaunches > 10) {
    push('limits', 'relaunches', 'invalid_relaunches', `limits.relaunches must be an integer between 0 and 10 (got ${limits.relaunches}).`)
  }

  for (const input of stage.inputs) {
    if (!earlierOutputs.get(input.stageId)?.has(input.output)) {
      push('io', 'inputs', 'unknown_input_ref', `Input "${input.stageId}.${input.output}" does not reference an earlier stage's declared output.`)
    }
  }

  const stageOutputKeys = new Set<string>()
  for (const output of stage.outputs) {
    if (!output.key.trim() || !output.path.trim()) {
      push('io', 'outputs', 'invalid_output_spec', 'Declared output must have non-empty key and path.')
    } else if (stageOutputKeys.has(output.key)) {
      push('io', 'outputs', 'duplicate_output_key', `Duplicate declared output key "${output.key}".`)
    } else {
      stageOutputKeys.add(output.key)
    }
  }
  if (stageId.trim()) {
    earlierOutputs.set(stageId, stageOutputKeys)
  }
}

export function validatePipelineDefinition(def: PipelineDefinition): PipelineValidationIssue[] {
  const issues: PipelineValidationIssue[] = []
  if (!isValidPipelineId(def.id)) {
    issues.push({
      tab: 'meta',
      field: 'id',
      code: 'invalid_pipeline_id',
      message: 'Pipeline id must match ^[a-z0-9][a-z0-9_-]{0,63}$.'
    })
  }
  if (!def.name.trim()) {
    issues.push({
      tab: 'meta',
      field: 'name',
      code: 'empty_pipeline_name',
      message: 'Pipeline name must not be empty.'
    })
  }
  if (def.stages.length === 0) {
    issues.push({
      tab: 'meta',
      field: 'stages',
      code: 'empty_stages',
      message: 'Pipeline must define at least one stage.'
    })
    return issues
  }

  const seenStageIds = new Set<string>()
  const earlierOutputs = new Map<string, Set<string>>()
  for (const stage of def.stages) {
    validateStage(stage, seenStageIds, earlierOutputs, issues)
  }
  return issues
}

function normalizeRoundSideInput(side: unknown): unknown {
  if (!isPlainRecord(side)) {
    return side
  }
  return {
    cast: side.cast === undefined ? null : side.cast,
    skill: side.skill === undefined ? null : side.skill,
    prompt: side.prompt === undefined ? null : side.prompt,
    ...side
  }
}

function normalizeStageInput(stage: unknown): unknown {
  if (!isPlainRecord(stage)) {
    return stage
  }
  const rounds = isPlainRecord(stage.rounds)
    ? {
        ...stage.rounds,
        ...(stage.rounds.check !== undefined ? { check: normalizeRoundSideInput(stage.rounds.check) } : {}),
        ...(stage.rounds.fix !== undefined ? { fix: normalizeRoundSideInput(stage.rounds.fix) } : {}),
        ...(stage.rounds.agent !== undefined ? { agent: normalizeRoundSideInput(stage.rounds.agent) } : {})
      }
    : stage.rounds === undefined
      ? null
      : stage.rounds
  return {
    skill: stage.skill === undefined ? null : stage.skill,
    prompt: stage.prompt === undefined ? null : stage.prompt,
    cast: stage.cast === undefined ? null : stage.cast,
    ...stage,
    rounds
  }
}

export function parsePipelineYaml(
  id: string,
  rawYaml: string
): { definition: PipelineDefinition | null; issues: PipelineValidationIssue[] } {
  if (!isValidPipelineId(id)) {
    return {
      definition: null,
      issues: [
        {
          tab: 'meta',
          field: 'id',
          code: 'invalid_pipeline_id',
          message: `Pipeline id "${id}" must match ^[a-z0-9][a-z0-9_-]{0,63}$.`
        }
      ]
    }
  }

  const doc = parseDocument(rawYaml)
  if (doc.errors.length > 0) {
    return {
      definition: null,
      issues: doc.errors.map((err) => ({ tab: 'meta', code: 'yaml_syntax', message: err.message }))
    }
  }

  const rawValue: unknown = doc.toJS()
  if (!isPlainRecord(rawValue)) {
    return {
      definition: null,
      issues: [{ tab: 'meta', code: 'yaml_not_mapping', message: 'Pipeline YAML must be a mapping object.' }]
    }
  }

  const issues: PipelineValidationIssue[] = []
  if (rawValue.id !== undefined && rawValue.id !== id) {
    issues.push({
      tab: 'meta',
      field: 'id',
      code: 'id_mismatch',
      message: `YAML id "${String(rawValue.id)}" does not match pipeline id "${id}".`
    })
  }

  const candidate: Record<string, unknown> = {
    ...rawValue,
    id,
    ...(Array.isArray(rawValue.stages) ? { stages: rawValue.stages.map(normalizeStageInput) } : {})
  }

  const parsed = pipelineDefinitionInputSchema.safeParse(candidate)
  if (!parsed.success) {
    for (const zodIssue of parsed.error.issues) {
      issues.push(mapZodIssue(zodIssue, candidate))
    }
    return { definition: null, issues }
  }

  issues.push(...validatePipelineDefinition(parsed.data))
  return issues.length > 0
    ? { definition: null, issues }
    : { definition: parsed.data, issues: [] }
}

export function validatePipelineLibrary(
  entries: readonly PipelineLibraryEntry[]
): PipelineLibraryEntry[] {
  const ownersByKind = new Map<string, string[]>()
  for (const entry of entries) {
    if (!entry.definition) {
      continue
    }
    for (const kind of new Set(entry.definition.defaultFor)) {
      const owners = ownersByKind.get(kind) ?? []
      owners.push(entry.id)
      ownersByKind.set(kind, owners)
    }
  }

  return entries.map((entry) => {
    if (!entry.definition) {
      return entry
    }
    const duplicateKinds = [...new Set(entry.definition.defaultFor)].filter(
      (kind) => (ownersByKind.get(kind)?.length ?? 0) > 1
    )
    if (duplicateKinds.length === 0) {
      return entry
    }
    const extraIssues: PipelineValidationIssue[] = duplicateKinds.map((kind) => ({
      tab: 'meta',
      field: 'defaultFor',
      code: 'duplicate_default_kind',
      message: `Issue kind "${kind}" is set as default on multiple pipelines (${ownersByKind.get(kind)?.join(', ') ?? ''}).`
    }))
    return { ...entry, valid: false, issues: [...entry.issues, ...extraIssues] }
  })
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true
  }
  if (a === null || b === null || typeof a !== typeof b) {
    return false
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => deepEqual(v, b[i]))
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const aKeys = Object.keys(a).filter((k) => a[k] !== undefined)
    const bKeys = Object.keys(b).filter((k) => b[k] !== undefined)
    return aKeys.length === bKeys.length && aKeys.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]))
  }
  return false
}

function nodeToJs(doc: Document, value: unknown): unknown {
  return isNode(value) ? value.toJS(doc) : value
}

function patchPlainObjectInMap(
  doc: Document,
  map: YAMLMap,
  path: (string | number)[],
  nextObj: object,
  isRoot: boolean
): void {
  const nextEntries = Object.entries(nextObj).filter(([, v]) => v !== undefined)
  const nextMap = new Map<string, unknown>(nextEntries)

  map.items = map.items.filter(
    (pair) => !(isScalar(pair.key) && typeof pair.key.value === 'string' && !nextMap.has(pair.key.value))
  )

  for (const [key, nextVal] of nextEntries) {
    const existingNode = map.get(key, true)
    if (isRoot && key === 'stages' && Array.isArray(nextVal) && isSeq(existingNode)) {
      patchStagesSeq(doc, existingNode, [...path, key], nextVal)
      continue
    }
    if (existingNode === undefined) {
      doc.setIn([...path, key], nextVal)
      continue
    }
    if (deepEqual(nodeToJs(doc, existingNode), nextVal)) {
      continue
    }
    if (isMap(existingNode) && isPlainRecord(nextVal)) {
      patchPlainObjectInMap(doc, existingNode, [...path, key], nextVal, false)
    } else if (isSeq(existingNode) && Array.isArray(nextVal)) {
      patchPlainSeq(doc, existingNode, [...path, key], nextVal)
    } else {
      doc.setIn([...path, key], nextVal)
    }
  }
}

function patchPlainSeq(
  doc: Document,
  seq: YAMLSeq,
  path: (string | number)[],
  nextArr: unknown[]
): void {
  const nextItems: unknown[] = []
  for (let i = 0; i < nextArr.length; i += 1) {
    const nextVal = nextArr[i]
    const existingItem = seq.items[i]
    if (isMap(existingItem) && isPlainRecord(nextVal)) {
      patchPlainObjectInMap(doc, existingItem, [...path, i], nextVal, false)
      nextItems.push(existingItem)
    } else if (isSeq(existingItem) && Array.isArray(nextVal)) {
      patchPlainSeq(doc, existingItem, [...path, i], nextVal)
      nextItems.push(existingItem)
    } else if (deepEqual(nodeToJs(doc, existingItem), nextVal)) {
      nextItems.push(existingItem)
    } else if (isScalar(existingItem) && !isPlainRecord(nextVal) && !Array.isArray(nextVal)) {
      existingItem.value = nextVal
      nextItems.push(existingItem)
    } else {
      nextItems.push(doc.createNode(nextVal))
    }
  }
  seq.items = nextItems
}

function patchStagesSeq(
  doc: Document,
  seq: YAMLSeq,
  path: (string | number)[],
  nextStages: unknown[]
): void {
  const existingById = new Map<string, YAMLMap>()
  for (const item of seq.items) {
    if (!isMap(item)) {
      continue
    }
    const idVal = item.get('id', false)
    if (typeof idVal === 'string' && idVal.length > 0 && !existingById.has(idVal)) {
      existingById.set(idVal, item)
    }
  }

  // Reorder existing nodes first so doc.setIn paths match final indices.
  seq.items = nextStages.map((stage) => {
    const stageId = isPlainRecord(stage) && typeof stage.id === 'string' ? stage.id : null
    return (stageId !== null ? existingById.get(stageId) : undefined) ?? doc.createNode(stage)
  })

  for (let i = 0; i < nextStages.length; i += 1) {
    const item = seq.items[i]
    const stage = nextStages[i]
    if (isMap(item) && isPlainRecord(stage)) {
      patchPlainObjectInMap(doc, item, [...path, i], stage, false)
    }
  }
}

export function applyPipelinePatchToYaml(existingRaw: string, nextDef: PipelineDefinition): string {
  const doc = parseDocument(existingRaw)
  if (doc.errors.length > 0 || !isMap(doc.contents)) {
    return new Document(nextDef).toString()
  }
  patchPlainObjectInMap(doc, doc.contents, [], nextDef, true)
  return doc.toString()
}
