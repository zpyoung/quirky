import {
  Document,
  LineCounter,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type Range,
  type YAMLMap,
  type YAMLSeq
} from 'yaml'
import {
  isValidWorkflowId,
  type WorkflowDefinition,
  type WorkflowProblem,
  type WorkflowProblemCode
} from './workflow-types'
import { workflowToYamlObject } from './workflow-yaml-object'
import { readWorkflowDefinition } from './workflow-yaml-read'
import { isPlainRecord, type YamlPath } from './workflow-yaml-schema'

export type { WorkflowProblem, WorkflowProblemCode } from './workflow-types'

const FLOW_STYLE_KEYS: ReadonlySet<string> = new Set([
  'match',
  'condition',
  'wait',
  'issue_action',
  'notify'
])
const TO_STRING_OPTIONS = { lineWidth: 0 }
const POSITION_SUFFIX = /\s+at line \d+, column \d+:?\s*$/

function locatePath(doc: Document, path: readonly (string | number)[]): Range | null {
  let node: unknown = doc.contents
  let found: Range | null = null
  for (const segment of path) {
    if (isMap(node)) {
      const pair = node.items.find((item) => isScalar(item.key) && item.key.value === segment)
      if (!pair) {
        break
      }
      if (isNode(pair.key) && pair.key.range) {
        found = pair.key.range
      }
      node = pair.value
    } else if (isSeq(node)) {
      const item: unknown = node.items[Number(segment)]
      if (item === undefined) {
        break
      }
      if (isNode(item) && item.range) {
        found = item.range
      }
      node = item
    } else {
      break
    }
  }
  if (found) {
    return found
  }
  return isNode(doc.contents) && doc.contents.range ? doc.contents.range : null
}

function positionOf(
  doc: Document,
  lineCounter: LineCounter,
  path: readonly (string | number)[]
): { line: number; column: number } | null {
  const range = locatePath(doc, path)
  if (!range) {
    return null
  }
  const { line, col } = lineCounter.linePos(range[0])
  return line > 0 ? { line, column: col } : null
}

function unresolvedAliasRange(doc: Document): Range | null {
  let found: Range | null = null
  visit(doc, {
    Alias(_key, node) {
      if (node.resolve(doc) === undefined && node.range) {
        found = node.range
        return visit.BREAK
      }
      return undefined
    }
  })
  return found
}

function problemPath(problem: WorkflowProblem): string[] {
  const field = problem.field === undefined ? [] : problem.field.split('.')
  return problem.stepId === undefined ? field : ['steps', problem.stepId, ...field]
}

function problemFromPath(
  code: WorkflowProblemCode,
  message: string,
  path: YamlPath
): WorkflowProblem {
  const stepId = path[0] === 'steps' && typeof path[1] === 'string' ? path[1] : undefined
  const fieldPath = stepId === undefined ? path : path.slice(2)
  return {
    code,
    message,
    ...(stepId !== undefined ? { stepId } : {}),
    ...(fieldPath.length > 0 ? { field: fieldPath.join('.') } : {})
  }
}

/**
 * Parses a workflow file. Never throws: every failure comes back as a problem with the line and
 * column of the node it belongs to. `definition` is null whenever a problem makes the file
 * unreadable as a workflow (`invalid_id`, `yaml_syntax`, `yaml_not_mapping`, `schema`, or an
 * `unknown_action`, which has no step shape to carry). Graph and reference checks live in
 * `validateWorkflow`.
 */
export function parseWorkflowYaml(
  id: string,
  rawYaml: string
): { definition: WorkflowDefinition | null; problems: WorkflowProblem[] } {
  if (!isValidWorkflowId(id)) {
    return {
      definition: null,
      problems: [
        {
          code: 'invalid_id',
          message: `Workflow id "${id}" must match ^[a-z0-9][a-z0-9_-]{0,63}$.`
        }
      ]
    }
  }

  const lineCounter = new LineCounter()
  const doc = parseDocument(rawYaml, { lineCounter })
  if (doc.errors.length > 0) {
    return {
      definition: null,
      problems: doc.errors.map((error): WorkflowProblem => {
        const start = error.linePos?.[0]
        return {
          code: 'yaml_syntax',
          message: error.message.split('\n')[0].replace(POSITION_SUFFIX, ''),
          ...(start ? { line: start.line, column: start.col } : {})
        }
      })
    }
  }

  let raw: unknown
  try {
    raw = doc.toJS()
  } catch (error) {
    const range = unresolvedAliasRange(doc)
    const start = range ? lineCounter.linePos(range[0]) : null
    return {
      definition: null,
      problems: [
        {
          code: 'yaml_syntax',
          message: error instanceof Error ? error.message : 'Workflow YAML could not be read.',
          ...(start && start.line > 0 ? { line: start.line, column: start.col } : {})
        }
      ]
    }
  }
  if (!isPlainRecord(raw)) {
    return {
      definition: null,
      problems: [
        {
          code: 'yaml_not_mapping',
          message: 'Workflow YAML must be a mapping.',
          line: 1,
          column: 1
        }
      ]
    }
  }

  const problems: WorkflowProblem[] = []
  const definition = readWorkflowDefinition(id, raw, (code, message, path) => {
    const position = positionOf(doc, lineCounter, path)
    problems.push({
      ...problemFromPath(code, message, path),
      ...(position ? { line: position.line, column: position.column } : {})
    })
  })
  return { definition, problems }
}

/** Fills in `line` and `column` on problems that carry a step or field but no position yet. */
export function locateWorkflowProblems(
  rawYaml: string,
  problems: readonly WorkflowProblem[]
): WorkflowProblem[] {
  const lineCounter = new LineCounter()
  const doc = parseDocument(rawYaml, { lineCounter })
  return problems.map((problem) => {
    if (problem.line !== undefined) {
      return problem
    }
    const position = positionOf(doc, lineCounter, problemPath(problem))
    return position ? { ...problem, line: position.line, column: position.column } : problem
  })
}

/** The file text for a definition, with short collections written inline. */
export function serializeWorkflow(definition: WorkflowDefinition): string {
  const doc = new Document(workflowToYamlObject(definition))
  visit(doc, {
    Map(_key, node, path) {
      const parent = path.at(-1)
      const inFlowKey =
        isPair(parent) &&
        isScalar(parent.key) &&
        typeof parent.key.value === 'string' &&
        FLOW_STYLE_KEYS.has(parent.key.value)
      if (inFlowKey || path.some((ancestor) => isMap(ancestor) && ancestor.flow)) {
        node.flow = true
      }
    },
    Seq(_key, node) {
      if (node.items.every((item) => isScalar(item))) {
        node.flow = true
      }
    }
  })
  return doc.toString(TO_STRING_OPTIONS)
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
      a.every((value, index) => deepEqual(value, b[index]))
    )
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const aKeys = Object.keys(a).filter((key) => a[key] !== undefined)
    const bKeys = Object.keys(b).filter((key) => b[key] !== undefined)
    return (
      aKeys.length === bKeys.length &&
      aKeys.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]))
    )
  }
  return false
}

function nodeToJs(doc: Document, value: unknown): unknown {
  return isNode(value) ? value.toJS(doc) : value
}

function patchMap(
  doc: Document,
  map: YAMLMap,
  path: YamlPath,
  next: Record<string, unknown>
): void {
  const entries = Object.entries(next).filter(([, value]) => value !== undefined)
  const wanted = new Set(entries.map(([key]) => key))
  map.items = map.items.filter(
    (pair) =>
      !(isScalar(pair.key) && typeof pair.key.value === 'string' && !wanted.has(pair.key.value))
  )
  for (const [key, value] of entries) {
    const existing = map.get(key, true)
    if (existing === undefined) {
      doc.setIn([...path, key], value)
    } else if (!deepEqual(nodeToJs(doc, existing), value)) {
      if (isMap(existing) && isPlainRecord(value)) {
        patchMap(doc, existing, [...path, key], value)
      } else if (isSeq(existing) && Array.isArray(value)) {
        patchSeq(doc, existing, [...path, key], value)
      } else {
        doc.setIn([...path, key], value)
      }
    }
  }
}

function patchSeq(doc: Document, seq: YAMLSeq, path: YamlPath, next: unknown[]): void {
  seq.items = next.map((value, index) => {
    const existing: unknown = seq.items[index]
    if (isMap(existing) && isPlainRecord(value)) {
      patchMap(doc, existing, [...path, index], value)
      return existing
    }
    if (isSeq(existing) && Array.isArray(value)) {
      patchSeq(doc, existing, [...path, index], value)
      return existing
    }
    if (deepEqual(nodeToJs(doc, existing), value)) {
      return existing
    }
    if (isScalar(existing) && !isPlainRecord(value) && !Array.isArray(value)) {
      existing.value = value
      return existing
    }
    return doc.createNode(value)
  })
}

/**
 * Rewrites `existingRaw` to hold `next`, touching only the nodes that differ so comments,
 * ordering and inline style survive. Falls back to a fresh serialization when the existing
 * text is not a readable mapping.
 */
export function applyWorkflowPatchToYaml(existingRaw: string, next: WorkflowDefinition): string {
  const doc = parseDocument(existingRaw)
  if (doc.errors.length > 0 || !isMap(doc.contents)) {
    return serializeWorkflow(next)
  }
  patchMap(doc, doc.contents, [], workflowToYamlObject(next))
  return doc.toString(TO_STRING_OPTIONS)
}
