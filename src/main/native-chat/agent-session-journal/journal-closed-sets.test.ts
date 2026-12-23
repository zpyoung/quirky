// Every closed set a journal row is read against: a row kind, a lifecycle mutation kind, and each
// enum, literal or discriminant in a body. A new row or mutation kind, or a bumped row version,
// makes older builds refuse the chat as a newer Quirky's ("Update Quirky to open it"); a new value in a
// body's closed set at the same version is damage to them ("Unable to load this chat"), where a
// turn's context usage is dropped instead. This snapshot sits beside the row version so that a
// change to either is deliberate.
// A new item kind rides the open `body.kind` path, so its inner closed sets are never read by older builds and need no bump.

import { expect, it } from 'vitest'
import { z } from 'zod'
import { AGENT_SESSION_JOURNAL_TURN_ITEM_SCHEMA_VERSION } from '../../../shared/agent-session-journal-types'
import { workflowItem } from '../../../shared/plugins/workflow-journal'
import { AgentJournalItemBodySchema } from '../../../shared/agent-session-journal-schemas'
import { KNOWN_MUTATION_KINDS, KNOWN_ROW_KINDS } from './journal-row-schema'

type ClosedValue = string | number | boolean | null
type ClosedSets = Record<string, ClosedValue[]>

/** Nodes that hold no closed set and nothing nested. */
const LEAVES = new Set(['string', 'number', 'boolean', 'unknown', 'any', 'null', 'undefined'])

function isClosedValue(value: unknown): value is ClosedValue {
  return (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null
  )
}

/** `openEnum`: an enum with `z.string().transform(...)` beside it, so a value a newer host adds
 *  reads as the fallback. It is open by design and holds no closed set. */
function isOpenEnum(schema: z.ZodUnion): boolean {
  const [known, salvage, ...rest] = schema.options
  return (
    rest.length === 0 &&
    known instanceof z.ZodEnum &&
    salvage instanceof z.ZodPipe &&
    salvage.in instanceof z.ZodString &&
    salvage.out instanceof z.ZodTransform
  )
}

/** Walks a schema and collects, by path, every value a closed node allows. A plain union whose
 *  other arm takes any string for a discriminated arm's tag (blocks, goal states) is open there:
 *  older builds read a new tag as-is, so that path is listed apart. Throws on a node kind it does
 *  not know, so a new kind of schema cannot hide a closed set from this test. */
function collectClosedSets(
  schema: z.core.$ZodType,
  path: string,
  into: { closed: ClosedSets; catchAll: string[] }
): void {
  const join = (key: string) => (path ? `${path}.${key}` : key)
  // Only the plugin interprets these recursive JSON values. The envelope is still checked.
  if (schema === workflowItem.shape.payload && schema instanceof z.ZodLazy) {
    return
  }
  if (schema instanceof z.ZodLiteral || schema instanceof z.ZodEnum) {
    const kept = (into.closed[path] ??= [])
    const values = schema instanceof z.ZodLiteral ? [...schema.values] : schema.options
    for (const value of values) {
      if (isClosedValue(value) && !kept.includes(value)) {
        kept.push(value)
      }
    }
    kept.sort((left, right) => String(left).localeCompare(String(right)))
  } else if (schema instanceof z.ZodObject) {
    for (const [key, field] of Object.entries(schema.shape)) {
      collectClosedSets(field, join(key), into)
    }
  } else if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    collectClosedSets(schema.unwrap(), path, into)
  } else if (schema instanceof z.ZodArray) {
    collectClosedSets(schema.element, `${path}[]`, into)
  } else if (schema instanceof z.ZodUnion && isOpenEnum(schema)) {
    // an open enum salvages unknown values, so it holds no closed set
  } else if (schema instanceof z.ZodCatch) {
    // a catch reads whatever it cannot parse as its fallback, so nothing under it is closed
  } else if (schema instanceof z.ZodPipe && schema.out instanceof z.ZodTransform) {
    // a transform output names no value, so only what the pipe reads can be closed
    collectClosedSets(schema.in, path, into)
  } else if (schema instanceof z.ZodUnion) {
    for (const option of schema.options) {
      collectClosedSets(option, path, into)
    }
    for (const tag of catchAllTags(schema.options)) {
      delete into.closed[join(tag)]
      into.catchAll.push(join(tag))
    }
  } else if (!LEAVES.has(schema._zod.def.type)) {
    throw new Error(`no rule for a ${schema._zod.def.type} schema at ${path || 'the root'}`)
  }
}

/** Tags a discriminated arm keys on that another arm of the same union accepts as any string. */
function catchAllTags(options: readonly z.core.$ZodType[]): string[] {
  const tags = options.flatMap((option) =>
    option instanceof z.ZodDiscriminatedUnion ? [option.def.discriminator] : []
  )
  return tags.filter((tag) =>
    options.some(
      (option) => option instanceof z.ZodObject && option.shape[tag] instanceof z.ZodString
    )
  )
}

function journalClosedSets() {
  const closed: ClosedSets = {
    'row.kind': [...KNOWN_ROW_KINDS.keys()].sort(),
    'row.mutations[].kind': [...KNOWN_MUTATION_KINDS.keys()].sort()
  }
  const into = { closed, catchAll: new Array<string>() }
  collectClosedSets(AgentJournalItemBodySchema, 'body', into)
  return { v: AGENT_SESSION_JOURNAL_TURN_ITEM_SCHEMA_VERSION, ...into }
}

/** Recorded with the row version it holds for. Change it only together with that decision. */
const SNAPSHOT = {
  v: 3,
  closed: {
    'row.kind': ['dispatch', 'epoch', 'item', 'lifecycle-batch', 'submission', 'tombstone'],
    'row.mutations[].kind': ['item', 'tombstone'],
    'body.contextUsage.used.kind': ['estimate', 'report', 'unknown'],
    'body.direction': ['incoming', 'outgoing'],
    'body.contextUsage.used.categories[].deferred': [true],
    'body.status': ['approved', 'not-answered', 'revised', 'waiting'],
    'body.reason': ['feedback', 'mode-switch', 'restarted', 'stopped'],
    'body.source': ['edit-tools', 'git-tree'],
    'body.files[].status': ['added', 'deleted', 'modified', 'renamed'],
    'body.mode': ['accept-edits', 'ask', 'auto', 'full-access', 'plan'],
    'body.previous': ['accept-edits', 'ask', 'auto', 'full-access', 'plan'],
    'body.placement': ['inline', 'pane'],
    // The workflow item is new on the open body.kind path, so existing rows stay at v3.
    'body.version': [1],
    'body.state': ['failed', 'passed', 'running'],
    'body.permission.from': ['accept-edits', 'ask', 'auto', 'full-access'],
    'body.permission.to': ['accept-edits', 'ask', 'auto', 'full-access'],
    'body.handoff.state': ['fresh-fallback', 'pending', 'sent'],
    'body.handoff.kind': ['catch-up', 'full'],
    'body.handoff.reason': ['account-gone', 'catch-up-too-large', 'not-resumable'],
    'body.origin': ['agent', 'fork', 'picked', 'rewind', 'switch', 'user'],
    'body.source.kind': ['personal', 'plugin', 'project', 'quirky']
  },
  catchAll: ['body.blocks[].type', 'body.subject.kind', 'body.threadGoal.state', 'body.kind']
}

it('changes no closed set of a journal row without the row version', () => {
  expect(
    journalClosedSets(),
    'A new closed-set value without a row-version bump makes older builds call the chat ' +
      'damaged, where with the bump they say to update Quirky. Bump v, then update this snapshot.'
  ).toEqual(SNAPSHOT)
})
