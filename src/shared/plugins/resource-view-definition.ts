import { z } from 'zod'
import { sanitizeCrashReportString } from '../crash-report-redaction'
import { looksLikeCredential } from '../credential-like-text'
import { resourceFieldPath } from './live-resources'
import { isQualifiedPluginKey } from './plugin-tab-key'
import { workflowKey } from './workflow-key'

export const RESOURCE_VIEW_LIMITS = {
  bytes: 16_384,
  depth: 12,
  /** Values looked at before anything else, since one object can hold another many times over. */
  values: 2000,
  sources: 4,
  problems: 12
} as const

const MAX_TEXT = 500
/** Not markup or a link. */
function isPlainText(text: string): boolean {
  return (
    text.length <= MAX_TEXT &&
    !/<[/!?a-z]|:\/\/|\b(?:javascript|vbscript):|\bdata:[a-z]+\/|\bwww\./i.test(text)
  )
}
const plainText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u, 'must be one line of visible text')
    .refine((text) => text.trim() !== '', 'must not be blank')
    .refine(isPlainText, 'must be plain text without markup or links')
const label = plainText(80)

const sourceId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)
const source = z.strictObject({
  id: sourceId,
  provider: z.string().refine(isQualifiedPluginKey),
  type: workflowKey,
  key: workflowKey.refine(isPlainText, 'must be plain text'),
  schema: z.number().int().positive()
})
export type ResourceViewSource = z.infer<typeof source>

const shown = {
  field: resourceFieldPath,
  format: z.enum(['text', 'number', 'money', 'time']).default('text'),
  /** The field that holds the currency of an amount in millionths. */
  currency: resourceFieldPath.optional()
}
type Shown = { format: string; currency?: string }
const hasCurrency = ({ format, currency }: Shown) => (format === 'money') === Boolean(currency)
const NEEDS_CURRENCY = 'money, and only money, names the field that holds its currency'

const binding = z
  .strictObject({ source: sourceId, record: workflowKey, ...shown })
  .refine(hasCurrency, NEEDS_CURRENCY)
export type ResourceViewBinding = z.infer<typeof binding>

const leaves = [
  z.strictObject({ template: z.literal('note'), text: plainText(MAX_TEXT) }),
  z.strictObject({
    template: z.literal('metric'),
    label,
    value: binding,
    detail: binding.optional()
  }),
  z.strictObject({ template: z.literal('progress'), label, done: binding, total: binding }),
  z.strictObject({
    template: z.literal('facts'),
    label,
    items: z
      .array(z.strictObject({ label, value: binding }))
      .min(1)
      .max(16)
  }),
  z.strictObject({
    template: z.literal('table'),
    label,
    source: sourceId,
    /** Every record whose ID starts with this is a row. */
    records: workflowKey,
    columns: z
      .array(z.strictObject({ label, ...shown }).refine(hasCurrency, NEEDS_CURRENCY))
      .min(1)
      .max(8)
  })
] as const
const columns = z.strictObject({
  template: z.literal('columns'),
  blocks: z.array(z.discriminatedUnion('template', leaves)).min(1).max(4)
})
const section = z.strictObject({
  template: z.literal('section'),
  label,
  blocks: z
    .array(z.discriminatedUnion('template', [...leaves, columns]))
    .min(1)
    .max(12)
})
const block = z.discriminatedUnion('template', [...leaves, columns, section])
type ResourceViewBlock = z.infer<typeof block>
type ResourceViewLeaf = z.infer<(typeof leaves)[number]>

const definitionShape = z.strictObject({
  version: z.literal(1),
  title: plainText(80),
  /** What someone reads where the view itself can't be drawn. */
  description: plainText(MAX_TEXT),
  sources: z.array(source).min(1).max(RESOURCE_VIEW_LIMITS.sources),
  blocks: z.array(block).min(1).max(12)
})

export type ResourceViewUse = {
  fields: string[]
  /** Exact record IDs, and the starts of the IDs that a table covers. */
  records: string[]
  prefixes: string[]
}

function leavesOf(blocks: readonly ResourceViewBlock[]): ResourceViewLeaf[] {
  return blocks.flatMap((item) => ('blocks' in item ? leavesOf(item.blocks) : [item]))
}

/** Everything a view takes from its resources, by source ID. It asks for nothing else. */
export function resourceViewUses(
  blocks: readonly ResourceViewBlock[]
): ReadonlyMap<string, ResourceViewUse> {
  const uses = new Map<string, ResourceViewUse>()
  const add = (id: string, kind: keyof ResourceViewUse, ...values: (string | undefined)[]) => {
    const use = uses.get(id) ?? { fields: [], records: [], prefixes: [] }
    uses.set(id, use)
    use[kind].push(
      ...values.filter((value) => value !== undefined && !use[kind].includes(value)).map(String)
    )
  }
  for (const leaf of leavesOf(blocks)) {
    if (leaf.template === 'table') {
      add(leaf.source, 'prefixes', leaf.records)
      leaf.columns.forEach(({ field, currency }) => add(leaf.source, 'fields', field, currency))
      continue
    }
    for (const value of bindingsOf(leaf)) {
      add(value.source, 'records', value.record)
      add(value.source, 'fields', value.field, value.currency)
    }
  }
  return uses
}

function bindingsOf(leaf: Exclude<ResourceViewLeaf, { template: 'table' }>): ResourceViewBinding[] {
  switch (leaf.template) {
    case 'note':
      return []
    case 'metric':
      return leaf.detail ? [leaf.value, leaf.detail] : [leaf.value]
    case 'progress':
      return [leaf.done, leaf.total]
    case 'facts':
      return leaf.items.map(({ value }) => value)
  }
}

export const resourceViewDefinition = definitionShape.superRefine(({ sources, blocks }, ctx) => {
  const ids = sources.map(({ id }) => id)
  const uses = resourceViewUses(blocks)
  if (new Set(ids).size !== ids.length) {
    ctx.addIssue({ code: 'custom', path: ['sources'], message: 'must not repeat an id' })
  }
  if (ids.some((id) => !uses.has(id))) {
    ctx.addIssue({ code: 'custom', path: ['sources'], message: 'must not list an unused source' })
  }
  if ([...uses.keys()].some((id) => !ids.includes(id))) {
    ctx.addIssue({ code: 'custom', path: ['blocks'], message: 'names a source that is not listed' })
  }
})
export type ResourceViewDefinition = z.infer<typeof resourceViewDefinition>

export type ResourceViewProblem = { path: string; message: string }

/** Settles cycles, depth and size first, so nothing after this can be made to loop. */
function structureProblem(input: unknown): string | null {
  let values = 0
  const visit = (value: unknown, around: readonly unknown[]): string | null => {
    values += 1
    if (values > RESOURCE_VIEW_LIMITS.values) {
      return `must hold at most ${RESOURCE_VIEW_LIMITS.values} values`
    }
    if (typeof value !== 'object' || value === null) {
      return null
    }
    if (around.includes(value)) {
      return 'must not contain itself'
    }
    if (around.length >= RESOURCE_VIEW_LIMITS.depth) {
      return `must be at most ${RESOURCE_VIEW_LIMITS.depth} levels deep`
    }
    for (const child of Object.values(value)) {
      const problem = visit(child, [...around, value])
      if (problem) {
        return problem
      }
    }
    return null
  }
  const problem = visit(input, [])
  if (problem) {
    return problem
  }
  return new TextEncoder().encode(JSON.stringify(input) ?? '').length > RESOURCE_VIEW_LIMITS.bytes
    ? `must be at most ${RESOURCE_VIEW_LIMITS.bytes} bytes`
    : null
}

const WRITTEN_FIELDS: ReadonlySet<string> = new Set([
  'title',
  'description',
  'label',
  'text',
  'key'
])

/** Asked of a proposal only: the patterns grow, and a saved view must stay readable when they do. */
function privateTextProblems(value: unknown, path: readonly string[] = []): ResourceViewProblem[] {
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([name, child]) =>
      privateTextProblems(child, [...path, name])
    )
  }
  const isPrivate =
    typeof value === 'string' &&
    WRITTEN_FIELDS.has(path.at(-1) ?? '') &&
    (looksLikeCredential(value) || sanitizeCrashReportString(value, Infinity) !== value)
  return isPrivate ? [{ path: path.join('.'), message: 'must not hold a path or a secret' }] : []
}

/** Checks what an agent wrote. It holds data only, so nothing in it is ever run. */
export function readResourceViewDefinition(
  input: unknown
):
  | { ok: true; definition: ResourceViewDefinition }
  | { ok: false; problems: ResourceViewProblem[] } {
  const structure = structureProblem(input)
  if (structure) {
    return { ok: false, problems: [{ path: '', message: structure }] }
  }
  const parsed = resourceViewDefinition.safeParse(input)
  if (parsed.success) {
    const found = privateTextProblems(parsed.data).slice(0, RESOURCE_VIEW_LIMITS.problems)
    return found.length > 0 ? { ok: false, problems: found } : { ok: true, definition: parsed.data }
  }
  const problems = parsed.error.issues.slice(0, RESOURCE_VIEW_LIMITS.problems)
  return {
    ok: false,
    problems: problems.map(({ path, message }) => ({
      path: path.map(String).join('.'),
      message: message.slice(0, 200)
    }))
  }
}
