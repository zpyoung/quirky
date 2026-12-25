// The report an agent hands its `present` tool, and the one view each template turns it into. Every
// section becomes a view node that draws inert text: none can carry markup, a link, a field or an
// action.

import type { Nodes } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { z } from 'zod'
import { NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER } from '../native-chat-visual-directive'
import { isPlainObject, utf8Length } from '../view-spec/view-spec-check-state'
import {
  MAX_COLUMNS,
  MAX_TITLE_LENGTH,
  type ViewNode,
  type ViewSpec,
  type ViewValidationError
} from '../view-spec/view-spec-types'
import { checkViewSpec } from '../view-spec/view-spec-validation'

export const PRESENT_REPORT_LIMITS = {
  /** Leaves a bridge frame room for everything around the report. */
  bytes: 48 * 1024,
  summary: 1200,
  sections: 12,
  metrics: 12
} as const

const MAX_REPORTED_ERRORS = 10

/** Names one way of drawing a report. An id keeps its meaning forever: a change gets a new one. */
export const REPORT_TEMPLATE_IDS = ['report.v1'] as const
export type ReportTemplateId = (typeof REPORT_TEMPLATE_IDS)[number]

/** The template of a report that was shown, as the model wrote it. */
export function reportTemplate(report: unknown): ReportTemplateId {
  const asked = z.object({ template: z.enum(REPORT_TEMPLATE_IDS) }).safeParse(report)
  return asked.data?.template ?? 'report.v1'
}

type AdaptedReport =
  | { ok: true; template: ReportTemplateId; summary: string; spec: ViewSpec }
  | { ok: false; errors: ViewValidationError[] }

const envelopeSchema = z.strictObject({
  template: z.enum(REPORT_TEMPLATE_IDS).default('report.v1'),
  title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  summary: z.string().trim().min(1).max(PRESENT_REPORT_LIMITS.summary),
  sections: z.array(z.record(z.string(), z.unknown())).min(1).max(PRESENT_REPORT_LIMITS.sections)
})
type ReportEnvelope = z.infer<typeof envelopeSchema>

type SectionNode = { node: ViewNode } | { errors: ViewValidationError[] }

/** One node checked on its own, its errors named after the report's fields and not the node's. */
function checkedNode(node: unknown, from: string, to: string): SectionNode {
  const checked = checkViewSpec({ title: 'Section', root: node })
  if (checked.ok) {
    return { node: checked.spec.root }
  }
  return {
    errors: checked.errors.map(({ path, message }) => ({
      path: path.startsWith(from) ? `${to}${path.slice(from.length)}` : to,
      message
    }))
  }
}

const fromFields =
  (type: ViewNode['type']) =>
  (content: unknown, path: string): SectionNode =>
    checkedNode({ type, props: content }, 'root.props', path)

const fromList =
  (type: ViewNode['type'], prop: string) =>
  (content: unknown, path: string): SectionNode =>
    checkedNode({ type, props: { [prop]: content } }, `root.props.${prop}`, path)

function fromMetrics(content: unknown, path: string): SectionNode {
  const most = PRESENT_REPORT_LIMITS.metrics
  if (!Array.isArray(content) || content.length === 0 || content.length > most) {
    return { errors: [{ path, message: `must be a list of 1 to ${most} metrics` }] }
  }
  const metrics = content.map((metric, at) => fromFields('stat')(metric, `${path}[${at}]`))
  const errors = metrics.flatMap((metric) => ('errors' in metric ? metric.errors : []))
  if (errors.length > 0) {
    return { errors }
  }
  const stats = metrics.flatMap((metric) => ('node' in metric ? [metric.node] : []))
  const rows = Array.from({ length: Math.ceil(stats.length / MAX_COLUMNS) }, (_, row) => ({
    type: 'columns' as const,
    children: stats.slice(row * MAX_COLUMNS, (row + 1) * MAX_COLUMNS)
  }))
  return { node: { type: 'stack', children: rows } }
}

const SECTION_CONTENT = {
  metrics: fromMetrics,
  table: fromFields('table'),
  comparison: fromFields('matrix'),
  code: fromFields('code'),
  status: fromList('status-list', 'items'),
  files: fromList('file-map', 'entries')
} as const

const REPORT_SECTION_KINDS = [
  'metrics',
  'table',
  'comparison',
  'code',
  'status',
  'files'
] as const satisfies readonly (keyof typeof SECTION_CONTENT)[]

function sectionNode(section: Record<string, unknown>, path: string): SectionNode {
  const { title } = section
  const kinds = REPORT_SECTION_KINDS.filter((kind) => section[kind] !== undefined)
  const unknown = Object.keys(section).filter(
    (key) => key !== 'title' && !REPORT_SECTION_KINDS.some((kind) => kind === key)
  )
  const allowed = REPORT_SECTION_KINDS.join(', ')
  if (unknown.length > 0) {
    return {
      errors: unknown.map((key) => ({
        path: `${path}.${key}`,
        message: `unknown section type; use one of ${allowed}`
      }))
    }
  }
  const [kind] = kinds
  if (!kind || kinds.length > 1) {
    return { errors: [{ path, message: `needs exactly one of ${allowed}` }] }
  }
  const content = SECTION_CONTENT[kind](section[kind], `${path}.${kind}`)
  if (title === undefined || 'errors' in content) {
    return content
  }
  return checkedNode(
    { type: 'section', props: { title }, children: [content.node] },
    'root.props.title',
    `${path}.title`
  )
}

function reportV1({ title, sections }: ReportEnvelope): SectionNode | { spec: ViewSpec } {
  const nodes = sections.map((section, at) => sectionNode(section, `sections[${at}]`))
  const errors = nodes.flatMap((node) => ('errors' in node ? node.errors : []))
  if (errors.length > 0) {
    return { errors }
  }
  const children = nodes.flatMap((node) => ('node' in node ? [node.node] : []))
  return { spec: { title, root: { type: 'stack', children } } }
}

const TEMPLATES = { 'report.v1': reportV1 } as const satisfies Record<
  ReportTemplateId,
  (report: ReportEnvelope) => SectionNode | { spec: ViewSpec }
>

const summaryMarkdown = unified().use(remarkParse).use(remarkGfm)

const NO_LINKS = 'must not contain links or images'
const NOT_IN_SUMMARY: Partial<Record<Nodes['type'], string>> = {
  html: 'must not contain HTML; put code in backticks',
  link: NO_LINKS,
  linkReference: NO_LINKS,
  image: NO_LINKS,
  imageReference: NO_LINKS,
  definition: NO_LINKS,
  footnoteReference: NO_LINKS,
  footnoteDefinition: NO_LINKS,
  table: 'must be plain sentences; put tables in sections',
  code: 'must be plain sentences; put code in sections'
}

/** `Map<string>` is prose about code, though Markdown reads its end as a tag. */
function isTypeArgument(value: string, before: string): boolean {
  return /\w$/.test(before) && /^<(?!(?:br|hr|wbr|img|script|style)>)[a-z]\w*>$/i.test(value)
}

/** The chat draws the summary as an ordinary reply; this is what would be more than text there. */
function summaryProblems(summary: string): string[] {
  const problems = new Set<string>()
  const check = (node: Nodes): void => {
    const refusal = NOT_IN_SUMMARY[node.type]
    const before = summary.slice(0, node.position?.start.offset)
    if (refusal && !(node.type === 'html' && isTypeArgument(node.value, before))) {
      problems.add(refusal)
    } else if (node.type === 'text' && /[a-z][a-z0-9+.-]*:\/\/|\bwww\./i.test(node.value)) {
      problems.add(NO_LINKS)
    }
    if ('children' in node) {
      node.children.forEach(check)
    }
  }
  check(summaryMarkdown.parse(summary))
  if (summary.includes(NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER)) {
    problems.add('must not contain a visual directive')
  }
  return [...problems]
}

function fieldPath(path: readonly PropertyKey[]): string {
  const joined = path
    .map((part) => (typeof part === 'number' ? `[${part}]` : `.${String(part)}`))
    .join('')
  return joined.replace(/^\./, '') || 'report'
}

function refused(errors: readonly ViewValidationError[]): AdaptedReport {
  return {
    ok: false,
    errors: errors.slice(0, MAX_REPORTED_ERRORS).map(({ path, message }) => ({
      path: path.slice(0, 200),
      message: message.slice(0, 400)
    }))
  }
}

/** The view and summary of a report an agent wrote, or what is wrong with each of its fields. */
export function adaptReport(raw: unknown): AdaptedReport {
  if (!isPlainObject(raw)) {
    return refused([{ path: 'report', message: 'must be an object' }])
  }
  const bytes = utf8Length(JSON.stringify(raw))
  if (bytes > PRESENT_REPORT_LIMITS.bytes) {
    const most = PRESENT_REPORT_LIMITS.bytes
    return refused([{ path: 'report', message: `is ${bytes} bytes; the limit is ${most}` }])
  }
  const envelope = envelopeSchema.safeParse(raw)
  if (!envelope.success) {
    return refused(
      envelope.error.issues.map(({ path, message }) => ({ path: fieldPath(path), message }))
    )
  }
  const { template, summary } = envelope.data
  const problems = summaryProblems(summary).map((message) => ({ path: 'summary', message }))
  const drawn = TEMPLATES[template](envelope.data)
  if (problems.length > 0 || !('spec' in drawn)) {
    return refused([...problems, ...('errors' in drawn ? drawn.errors : [])])
  }
  const checked = checkViewSpec(drawn.spec)
  return checked.ok
    ? { ok: true, template, summary, spec: checked.spec }
    : refused(checked.errors.map(({ message }) => ({ path: 'report', message })))
}
