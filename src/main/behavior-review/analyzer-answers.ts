// What the host reads from the analyzer plugin's answers. The plugin ships on its own, so anything
// this build doesn't know is left out instead of failing the whole answer.

import { z } from 'zod'
import {
  BehaviorReviewSchema,
  type BehaviorPassage,
  type BehaviorReview
} from '../../shared/behavior-review/behavior-review'
import { salvagingArray } from '../../shared/zod-salvage'

const MAX = {
  text: 300,
  triggers: 4,
  outcomes: 8,
  passages: 8,
  conditions: 4,
  steps: 12,
  unknowns: 5,
  tests: 5
} as const

const count = z.number().int().nonnegative()
const omittedCount = count.optional().catch(undefined)

const readyIndex = z.object({
  generationId: z.string(),
  complete: z.boolean(),
  publishedAt: z.number()
})
export type ReadyIndex = z.infer<typeof readyIndex>

export const pinnedIndexAnswer = z.discriminatedUnion('status', [
  readyIndex.extend({ status: z.literal('ready') }),
  z.object({ status: z.literal('building'), done: count, total: count }),
  z.object({ status: z.literal('cancelled') }),
  z.object({ status: z.literal('unavailable'), reason: z.string() })
])

export const savedIndexesAnswer = z.object({
  baseline: readyIndex.nullable(),
  current: readyIndex.nullable()
})

const place = z.object({ path: z.string(), symbol: z.string().nullable() })
const operand = z.object({
  is: z.string(),
  label: z.string().optional(),
  value: z.union([z.string(), z.number()]).optional()
})
const term = z.object({
  op: z.string(),
  negated: z.literal(true).optional(),
  left: operand,
  right: operand.optional()
})
const condition = z.object({
  kind: z.string(),
  runsWhen: z.string(),
  join: z.string().optional(),
  terms: z.array(term),
  termsOmitted: omittedCount
})
const observed = z.object({
  conditions: salvagingArray(condition),
  conditionsOmitted: omittedCount,
  limit: z.object({ value: z.number(), label: z.string().optional() }).nullable().optional(),
  delay: z.object({ kind: z.string(), ms: z.number().optional() }).optional(),
  handling: z.string().optional(),
  order: z.array(z.string()).optional(),
  value: operand.optional(),
  citations: salvagingArray(
    z.object({ path: z.string(), range: z.tuple([count, count, count, count]) })
  )
})
const analyzedChange = z.object({
  id: z.string(),
  kind: z.string(),
  materiality: z.string(),
  capability: place,
  triggers: salvagingArray(
    place.extend({ via: z.object({ name: z.string().nullable() }).optional() })
  ),
  before: observed.nullable(),
  after: observed.nullable(),
  outcomes: salvagingArray(z.object({ name: z.string(), change: z.string() })),
  inferred: salvagingArray(z.object({ claim: z.string(), delayMs: z.number().optional() })),
  unknowns: salvagingArray(z.object({ reason: z.string(), name: z.string().optional() })),
  tests: salvagingArray(place)
})

export const comparisonAnswer = z.object({
  status: z.string(),
  reason: z.string().optional(),
  changes: salvagingArray(analyzedChange),
  cursor: z.string().nullable(),
  gaps: salvagingArray(z.object({ reason: z.string(), count: count.optional() })),
  omitted: z.object({ high: count, medium: count, low: count })
})
export type ComparisonAnswer = z.infer<typeof comparisonAnswer>
type AnalyzedSide = z.infer<typeof observed>
type Operand = z.infer<typeof operand>

const cut = (text: string): string =>
  text.length > MAX.text ? `${text.slice(0, MAX.text - 1)}…` : text

function operandText({ label, value }: Operand): string {
  return label ?? (value === undefined ? '…' : String(value))
}

const OPPOSITE: Record<string, string> = { '===': '!==', '==': '!=', '<': '>=', '>': '<=' }

function termText({ op, negated, left, right }: z.infer<typeof term>): string {
  if (op === 'truthy' || !right) {
    return `${negated ? '!' : ''}${operandText(left)}`
  }
  const opposite = OPPOSITE[op]
  const text = `${operandText(left)} ${negated && opposite ? opposite : op} ${operandText(right)}`
  return negated && !opposite ? `!(${text})` : text
}

/** A condition as code. `if (a) return` before a step reads `!a`, because that is when it runs. */
function conditionText({
  kind,
  runsWhen,
  join,
  terms,
  termsOmitted
}: z.infer<typeof condition>): string {
  if (terms.length === 0) {
    return kind
  }
  const joined = [...terms.map(termText), ...(termsOmitted ? ['…'] : [])].join(
    join === 'any' ? ' || ' : join === 'mixed' ? ' … ' : ' && '
  )
  const [only] = terms
  if (runsWhen === 'fails') {
    return terms.length === 1 && only
      ? termText({ ...only, negated: only.negated ? undefined : true })
      : `!(${joined})`
  }
  return terms.length > 1 && join !== 'all' ? `(${joined})` : joined
}

/** A path as the reviewer knows it, or null for one outside what they review. */
export type ReviewedPath = (path: string) => string | null

function sideOf(name: 'before' | 'after', side: AnalyzedSide | null, reviewed: ReviewedPath) {
  if (!side) {
    return null
  }
  const { limit, delay, handling, order, value } = side
  const conditions = side.conditions.slice(0, MAX.conditions)
  const moreConditions = side.conditions.length > conditions.length || side.conditionsOmitted
  const passages = side.citations.flatMap(({ path, range }): BehaviorPassage[] => {
    const own = reviewed(path)
    const line = Math.max(1, range[0])
    return own === null ? [] : [{ side: name, path: own, line, endLine: Math.max(line, range[2]) }]
  })
  const unique = new Map(passages.map((one) => [`${one.path}\0${one.line}\0${one.endLine}`, one]))
  return {
    limit: limit && {
      value: limit.value,
      ...(limit.label ? { name: cut(limit.label) } : {})
    },
    delay,
    handling,
    order: order?.slice(0, MAX.steps).map(cut),
    value: value && cut(operandText(value)),
    conditions: [
      ...conditions.map((one) => cut(conditionText(one))),
      ...(moreConditions ? ['…'] : [])
    ],
    passages: [...unique.values()].slice(0, MAX.passages)
  }
}

function changeOf(change: z.infer<typeof analyzedChange>, reviewed: ReviewedPath) {
  const { id, kind, materiality, capability, outcomes, unknowns } = change
  const placeOf = ({ path, symbol }: z.infer<typeof place>) => {
    const own = reviewed(path)
    return own === null ? [] : [{ path: own, symbol: symbol && cut(symbol) }]
  }
  return placeOf(capability).map((own) => ({
    id,
    kind,
    materiality,
    capability: own,
    triggers: change.triggers
      .slice(0, MAX.triggers)
      .flatMap(({ via, ...trigger }) =>
        placeOf(trigger).map((from) => ({ ...from, ...(via?.name ? { name: cut(via.name) } : {}) }))
      ),
    before: sideOf('before', change.before, reviewed),
    after: sideOf('after', change.after, reviewed),
    outcomes: outcomes
      .slice(0, MAX.outcomes)
      .map(({ name, change: outcome }) => ({ name: cut(name), change: outcome })),
    risks: change.inferred,
    unknowns: unknowns
      .slice(0, MAX.unknowns)
      .map(({ reason, name }) => ({ reason, ...(name ? { name: cut(name) } : {}) })),
    tests: change.tests.slice(0, MAX.tests).flatMap(placeOf)
  }))
}

const NOT_COMPARED: ReadonlySet<string> = new Set([
  'files_not_compared',
  'file_not_captured',
  'manifest_not_compared',
  'not_parsed'
])

/** The pages of one comparison as every client gets them, without anything the analyzer keeps. */
export function reviewOf(
  pages: readonly ComparisonAnswer[],
  versions: Pick<BehaviorReview, 'basis' | 'before' | 'after' | 'within'>,
  reviewed: ReviewedPath
): BehaviorReview {
  const [first] = pages
  const { high, medium, low } = first?.omitted ?? { high: 0, medium: 0, low: 0 }
  return BehaviorReviewSchema.parse({
    ...versions,
    partial:
      versions.basis === 'folder-captures' || pages.some((page) => page.status === 'partial'),
    changes: pages.flatMap((page) => page.changes.flatMap((change) => changeOf(change, reviewed))),
    omitted: high + medium + low,
    notCompared: (first?.gaps ?? [])
      .filter(({ reason }) => NOT_COMPARED.has(reason))
      .reduce((total, gap) => total + (gap.count ?? 1), 0)
  })
}
