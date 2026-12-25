import { z } from 'zod'
import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { canonicalDigest, type JsonValue } from './canonical-digest'
import { decisionReason, sha256Schema, type DecisionReason } from './evidence-records'

export const changeKindSchema = z.enum([
  'skill',
  'prompt',
  'reviewer',
  'model-binding',
  'stage',
  'routing-rule',
  'context-policy'
])

/** A JSON pointer. `*` matches one segment, and list entries with IDs are `id=<id>`. */
export const artifactPathSchema = z
  .string()
  .regex(/^(?:\/[^/]+)+$/)
  .max(1024)

/** Permits the path and everything below it. */
export const allowedChangeSchema = z.strictObject({
  kind: changeKindSchema,
  path: artifactPathSchema
})

export const artifactChangeSchema = z.strictObject({
  path: z.string().max(1024),
  kind: z.enum(['added', 'removed', 'replaced', 'reordered']),
  before: sha256Schema.nullable(),
  after: sha256Schema.nullable()
})

export type AllowedChange = z.infer<typeof allowedChangeSchema>
export type ArtifactChange = z.infer<typeof artifactChangeSchema>

type Entries = Map<string, JsonValue>

const escapeSegment = (key: string): string => key.replaceAll('~', '~0').replaceAll('/', '~1')

function isObject(value: JsonValue): value is Readonly<Record<string, JsonValue>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function objectEntries(value: JsonValue): Entries | null {
  return isObject(value)
    ? new Map(Object.entries(value).map(([key, entry]) => [escapeSegment(key), entry]))
    : null
}

/** Null unless every item has its own string `id`. Such a list is compared by ID, not position. */
function identifiedEntries(value: JsonValue): Entries | null {
  if (!Array.isArray(value)) {
    return null
  }
  const entries: Entries = new Map()
  for (const item of value) {
    if (!isObject(item) || !Object.hasOwn(item, 'id') || typeof item.id !== 'string') {
      return null
    }
    entries.set(`id=${escapeSegment(item.id)}`, item)
  }
  return entries.size === value.length ? entries : null
}

const contentDigest = (value: JsonValue): string => canonicalDigest('artifact-content', value)

function compareEntries(path: string, before: Entries, after: Entries): ArtifactChange[] {
  return [...new Set([...before.keys(), ...after.keys()])].sort().flatMap((key) => {
    const left = before.get(key)
    const right = after.get(key)
    if (left !== undefined && right !== undefined) {
      return compareValues(`${path}/${key}`, left, right)
    }
    return [
      {
        path: `${path}/${key}`,
        kind: left === undefined ? 'added' : 'removed',
        before: left === undefined ? null : contentDigest(left),
        after: right === undefined ? null : contentDigest(right)
      }
    ]
  })
}

function orderChange(path: string, before: Entries, after: Entries): ArtifactChange[] {
  const order = (from: Entries, other: Entries): string[] =>
    [...from.keys()].filter((key) => other.has(key))
  const left = order(before, after)
  const right = order(after, before)
  return left.every((key, index) => key === right[index])
    ? []
    : [
        {
          path,
          kind: 'reordered',
          before: contentDigest(left),
          after: contentDigest(right)
        }
      ]
}

function compareValues(path: string, before: JsonValue, after: JsonValue): ArtifactChange[] {
  if (canonicalJson(before) === canonicalJson(after)) {
    return []
  }
  const [leftObject, rightObject] = [objectEntries(before), objectEntries(after)]
  if (leftObject && rightObject) {
    return compareEntries(path, leftObject, rightObject)
  }
  const [leftList, rightList] = [identifiedEntries(before), identifiedEntries(after)]
  if (leftList && rightList) {
    return [...compareEntries(path, leftList, rightList), ...orderChange(path, leftList, rightList)]
  }
  return [{ path, kind: 'replaced', before: contentDigest(before), after: contentDigest(after) }]
}

/** Computed from both artifacts, so a worker's own description of its change is never trusted. */
export function diffArtifacts(before: JsonValue, after: JsonValue): ArtifactChange[] {
  return compareValues('', before, after)
}

/** Whether a pattern names the path or something above it. */
export function covers(pattern: string, path: string): boolean {
  const wanted = pattern.split('/')
  const actual = path.split('/')
  return (
    wanted.length <= actual.length &&
    wanted.every((segment, index) => segment === '*' || segment === actual[index])
  )
}

/** A replaced ancestor also replaces what is protected below it. */
function touches(pattern: string, path: string): boolean {
  const wanted = pattern.split('/')
  const actual = path.split('/')
  const shared = Math.min(wanted.length, actual.length)
  return wanted
    .slice(0, shared)
    .every((segment, index) => segment === '*' || segment === actual[index])
}

/** Anything not allowed is refused, and a protected path wins over an allowed one. */
export function artifactChangeProblems(
  changes: readonly ArtifactChange[],
  allowed: readonly AllowedChange[],
  protectedPaths: readonly string[]
): DecisionReason[] {
  return changes.flatMap(({ path, kind }) =>
    protectedPaths.some((pattern) => (kind === 'reordered' ? covers : touches)(pattern, path))
      ? [decisionReason('protected_path_changed', path)]
      : allowed.some((entry) => covers(entry.path, path))
        ? []
        : [decisionReason('change_not_allowed', path)]
  )
}
