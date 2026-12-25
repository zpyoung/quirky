import { Document, isMap, isNode, isSeq, parseDocument, type YAMLMap, type YAMLSeq } from 'yaml'
import {
  pipelineDefinitionSchema,
  validatePipelineDefinition,
  type PipelineDefinition,
  type StageHandoff,
  type PipelineValidationIssue
} from './pipeline-schema'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true
  }
  if (typeof a !== typeof b || a === null || b === null) {
    return false
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => deepEqual(item, b[idx]))
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const keysA = Object.keys(a)
    const keysB = Object.keys(b)
    return keysA.length === keysB.length && keysA.every((k) => deepEqual(a[k], b[k]))
  }
  return false
}

export function parsePipelineYaml(
  expectedId: string,
  rawYaml: string
): { definition: PipelineDefinition | null; issues: PipelineValidationIssue[] } {
  const doc = parseDocument(rawYaml)
  if (doc.errors.length > 0) {
    return {
      definition: null,
      issues: doc.errors.map((err) => ({
        tab: 'meta',
        code: 'yaml_syntax',
        message: err.message
      }))
    }
  }
  const raw = doc.toJS()
  if (!isPlainRecord(raw)) {
    return {
      definition: null,
      issues: [{ tab: 'meta', code: 'invalid_root', message: 'Pipeline YAML must be a mapping.' }]
    }
  }
  const candidate = {
    ...raw,
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id : expectedId
  }
  const parsed = pipelineDefinitionSchema.safeParse(candidate)
  if (!parsed.success) {
    return {
      definition: null,
      issues: parsed.error.issues.map((issue) => ({
        tab: issue.path[0] === 'stages' ? 'instructions' : 'meta',
        field: issue.path.join('.'),
        code: issue.code,
        message: issue.message
      }))
    }
  }
  const definition = parsed.data
  const issues = validatePipelineDefinition(definition)
  if (definition.id !== expectedId) {
    issues.push({
      tab: 'meta',
      field: 'id',
      code: 'id_mismatch',
      message: `Pipeline id "${definition.id}" must match "${expectedId}".`
    })
  }
  return { definition, issues }
}

function nodeToJs(doc: Document, value: unknown): unknown {
  return isNode(value) ? value.toJS(doc) : value
}

function patchObjectInMap(doc: Document, map: YAMLMap, nextObj: Record<string, unknown>): void {
  const nextKeys = new Set(Object.keys(nextObj))
  for (const pair of map.items.slice()) {
    const key = String(nodeToJs(doc, pair.key))
    if (!nextKeys.has(key)) {
      map.delete(key)
    }
  }
  for (const [key, nextVal] of Object.entries(nextObj)) {
    const existing = map.get(key, true)
    if (existing !== undefined && deepEqual(nodeToJs(doc, existing), nextVal)) {
      continue
    }
    if (key === 'stages' && isSeq(existing) && Array.isArray(nextVal)) {
      patchStagesSeq(doc, existing, nextVal)
      continue
    }
    if (isMap(existing) && isPlainRecord(nextVal)) {
      patchObjectInMap(doc, existing, nextVal)
      continue
    }
    map.set(key, doc.createNode(nextVal))
  }
}

function patchStagesSeq(doc: Document, seq: YAMLSeq, nextStages: unknown[]): void {
  const existingById = new Map<string, YAMLMap>()
  for (const item of seq.items) {
    if (isMap(item)) {
      const id = nodeToJs(doc, item.get('id', true))
      if (typeof id === 'string') {
        existingById.set(id, item)
      }
    }
  }
  seq.items = nextStages.map((stage) => {
    if (isPlainRecord(stage) && typeof stage.id === 'string') {
      const prev = existingById.get(stage.id)
      if (prev) {
        patchObjectInMap(doc, prev, stage)
        return prev
      }
    }
    return doc.createNode(stage)
  })
}

/** Updates YAML AST in-place so existing user comments and field ordering survive form edits. */
export function applyPipelinePatchToYaml(existingRaw: string, nextDef: PipelineDefinition): string {
  const doc = parseDocument(existingRaw)
  if (doc.errors.length > 0 || !isMap(doc.contents)) {
    const fresh = new Document(nextDef)
    return fresh.toString()
  }
  patchObjectInMap(doc, doc.contents, nextDef as unknown as Record<string, unknown>)
  return doc.toString()
}

/** Computes a compact unified line diff between two YAML revisions (#1014). */
export function diffYamlRevisions(beforeYaml: string, afterYaml: string): string {
  const a = beforeYaml.split(/\r?\n/)
  const b = afterYaml.split(/\r?\n/)
  const m = a.length
  const n = b.length
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array.from({ length: n + 1 }, () => 0))
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }
  const lines: string[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push(` ${a[i]}`)
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      lines.push(`-${a[i]}`)
      i++
    } else {
      lines.push(`+${b[j]}`)
      j++
    }
  }
  while (i < m) {
    lines.push(`-${a[i++]}`)
  }
  while (j < n) {
    lines.push(`+${b[j++]}`)
  }
  return lines.join('\n')
}

/** Changes only top-level fields, so a copy keeps its source's comments, order and omitted defaults. */
export function withPipelineFields(
  rawYaml: string,
  fields: Partial<Pick<PipelineDefinition, 'id' | 'name' | 'defaultFor'>>
): string {
  const doc = parseDocument(rawYaml)
  for (const [key, value] of Object.entries(fields)) {
    doc.set(key, doc.createNode(value))
  }
  return doc.toString({ lineWidth: 0 })
}

export type StageHandoffPlace = { stageId: string; side: 'stage' | 'agent' | 'check' | 'fix' }

/** Changes only one stage's handoff policy, and keeps the inputs approved beside it. */
export function withStageHandoffPolicy(
  rawYaml: string,
  { stageId, side }: StageHandoffPlace,
  policy: StageHandoff['policy'] | null
): string | null {
  const doc = parseDocument(rawYaml)
  const stages = doc.get('stages', true)
  const index = isSeq(stages)
    ? stages.items.findIndex(
        (item) => isMap(item) && nodeToJs(doc, item.get('id', true)) === stageId
      )
    : -1
  const place = ['stages', index, ...(side === 'stage' ? [] : ['rounds', side])]
  if (index === -1 || !isMap(doc.getIn(place, true))) {
    return null
  }
  if (policy === null) {
    doc.deleteIn([...place, 'handoff'])
  } else if (isMap(doc.getIn([...place, 'handoff'], true))) {
    doc.setIn([...place, 'handoff', 'policy'], policy)
  } else {
    doc.setIn([...place, 'handoff'], doc.createNode({ policy }))
  }
  return doc.toString({ lineWidth: 0 })
}

const CONTEXT_LINES = 3

const unchangedLines = (count: number): string =>
  `… ${count} unchanged ${count === 1 ? 'line' : 'lines'}`

/** The same diff with long unchanged runs replaced by how many lines they held. */
export function changedYamlLines(beforeYaml: string, afterYaml: string): string[] {
  const lines = diffYamlRevisions(beforeYaml, afterYaml).split('\n')
  const changed = lines.flatMap((line, index) => (line.startsWith(' ') ? [] : [index]))
  const shown: string[] = []
  let hidden = 0
  for (const [index, line] of lines.entries()) {
    if (changed.some((at) => Math.abs(at - index) <= CONTEXT_LINES)) {
      if (hidden > 0) {
        shown.push(unchangedLines(hidden))
        hidden = 0
      }
      shown.push(line)
    } else {
      hidden += 1
    }
  }
  return hidden > 0 && changed.length > 0 ? [...shown, unchangedLines(hidden)] : shown
}
