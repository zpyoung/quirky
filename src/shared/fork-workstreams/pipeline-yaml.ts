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
import {
  isPlainRecord,
  isValidPipelineId,
  mapZodIssue,
  validatePipelineDefinition
} from './pipeline-validation'
import { pipelineDefinitionInputSchema } from './workstream-pipeline-schema'
import type { PipelineDefinition, PipelineValidationIssue } from './workstream-pipeline-types'

export {
  isValidPipelineId,
  validatePipelineDefinition,
  validatePipelineLibrary
} from './pipeline-validation'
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
        ...(stage.rounds.check !== undefined
          ? { check: normalizeRoundSideInput(stage.rounds.check) }
          : {}),
        ...(stage.rounds.fix !== undefined
          ? { fix: normalizeRoundSideInput(stage.rounds.fix) }
          : {}),
        ...(stage.rounds.agent !== undefined
          ? { agent: normalizeRoundSideInput(stage.rounds.agent) }
          : {})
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
      issues: [
        {
          tab: 'meta',
          code: 'yaml_not_mapping',
          message: 'Pipeline YAML must be a mapping object.'
        }
      ]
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
  return issues.length > 0 ? { definition: null, issues } : { definition: parsed.data, issues: [] }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true
  }
  if (a === null || b === null || typeof a !== typeof b) {
    return false
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => deepEqual(v, b[i]))
    )
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const aKeys = Object.keys(a).filter((k) => a[k] !== undefined)
    const bKeys = Object.keys(b).filter((k) => b[k] !== undefined)
    return (
      aKeys.length === bKeys.length &&
      aKeys.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]))
    )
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
    (pair) =>
      !(isScalar(pair.key) && typeof pair.key.value === 'string' && !nextMap.has(pair.key.value))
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
