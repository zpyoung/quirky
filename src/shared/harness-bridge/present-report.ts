// The report an agent hands its `present` tool, and the one view each template turns it into. Every
// section becomes a view node that draws inert text: none can carry markup, a link, a field or an
// action. The templates for coding work take plain data instead, and write the summary themselves.

import { z } from 'zod'
import { proseProblems, recordClaimProblems } from './report-plain-text'
import { benchmarkV1 } from './report-templates/benchmark-template'
import type {
  CodingTemplate,
  DecisionDescriptor,
  DrawnTemplate
} from './report-templates/coding-template'
import { decisionForms } from './report-templates/decision-form'
import { decisionV1 } from './report-templates/decision-template'
import { planV1 } from './report-templates/plan-template'
import type { RecordedChecks } from './report-templates/recorded-checks'
import { progressV1, type RequestStanding } from './report-templates/request-progress'
import { behaviorReviewV1, reviewV1 } from './report-templates/review-templates'
import { line, reportedByAgent } from './report-templates/template-fields'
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
export const REPORT_TEMPLATE_IDS = [
  'report.v1',
  'decision.v1',
  'review.v1',
  'behavior-review.v1',
  'plan.v1',
  'benchmark.v1',
  'progress.v1'
] as const
export type ReportTemplateId = (typeof REPORT_TEMPLATE_IDS)[number]

/** Quirky keeps a report of these current: one request has one card of it, shown again in place. */
const KEPT_CURRENT: readonly ReportTemplateId[] = ['progress.v1', 'benchmark.v1']
export const isKeptCurrent = (template: ReportTemplateId): boolean =>
  KEPT_CURRENT.includes(template)

/** The template of a report that was shown, as the model wrote it. */
export function reportTemplate(report: unknown): ReportTemplateId {
  const asked = z.object({ template: z.enum(REPORT_TEMPLATE_IDS) }).safeParse(report)
  return asked.data?.template ?? 'report.v1'
}

/** The report in a `present` call as the chat stored it. `ask` stands beside the report there. */
export function reportOfCall(input: unknown): unknown {
  if (!isPlainObject(input)) {
    return input
  }
  const { ask: _ask, ...report } = input
  return report
}

type AdaptedReport =
  | {
      ok: true
      template: ReportTemplateId
      summary: string
      spec: ViewSpec
      decision: DecisionDescriptor | null
      /** The view holds a form that asks for `decision`. */
      asks: boolean
      /** It names checks, so it has to be read again with what Quirky recorded about them. */
      asksForChecks: boolean
    }
  | { ok: false; errors: ViewValidationError[] }

const envelopeSchema = z.strictObject({
  template: z.enum(REPORT_TEMPLATE_IDS).default('report.v1'),
  title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  summary: z.string().trim().min(1).max(PRESENT_REPORT_LIMITS.summary),
  sections: z.array(z.record(z.string(), z.unknown())).min(1).max(PRESENT_REPORT_LIMITS.sections),
  data: z.never({ error: 'needs one of the other templates; name it in template' }).optional()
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

/** Where the agent's own words read like a record of Quirky's. The fields of one row count as one
 *  text too, since a view draws them side by side. */
function recordClaims(content: unknown, path: string): ViewValidationError[] {
  if (typeof content === 'string') {
    return recordClaimProblems(content).map((message) => ({ path, message }))
  }
  if (typeof content !== 'object' || content === null) {
    return []
  }
  const fields = Object.entries(content)
  const inFields = fields.flatMap(([key, value]) =>
    recordClaims(value, Array.isArray(content) ? `${path}[${key}]` : `${path}.${key}`)
  )
  const sideBySide = fields.flatMap(([, value]) => (typeof value === 'string' ? [value] : []))
  return inFields.length > 0 ? inFields : recordClaims(sideBySide.join(' '), path)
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
  if ('errors' in content) {
    return content
  }
  // Code is quoted as it is, whatever it says.
  const claims = recordClaims(kind === 'code' ? { title } : section, path)
  if (claims.length > 0) {
    return { errors: claims }
  }
  if (title === undefined) {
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
  if (sections.some((section) => section.status !== undefined)) {
    children.push({ type: 'kv', props: { items: [reportedByAgent()] } })
  }
  return { spec: { title, root: { type: 'stack', children } } }
}

const plainTitle = line.refine(
  (title) => title.length <= MAX_TITLE_LENGTH,
  'must be at most 120 characters'
)
const FROM_THE_RECORD = 'is filled in by Quirky from what it recorded; leave it out'
const progressEnvelopeSchema = z.strictObject({
  template: z.literal('progress.v1'),
  title: plainTitle,
  data: z.never({ error: FROM_THE_RECORD }).optional(),
  summary: z.never({ error: FROM_THE_RECORD }).optional(),
  sections: z.never({ error: FROM_THE_RECORD }).optional()
})

const WRITTEN_BY_QUIRKY = 'is written by this template from data; leave it out'
const codingEnvelopeSchema = z.strictObject({
  template: z.enum(REPORT_TEMPLATE_IDS),
  title: plainTitle,
  data: z.unknown().refine((data) => data !== undefined, 'is required'),
  summary: z.never({ error: WRITTEN_BY_QUIRKY }).optional(),
  sections: z.never({ error: WRITTEN_BY_QUIRKY }).optional()
})

const CODING_TEMPLATES = {
  'decision.v1': decisionV1,
  'review.v1': reviewV1,
  'behavior-review.v1': behaviorReviewV1,
  'plan.v1': planV1,
  'benchmark.v1': benchmarkV1
} as const satisfies Record<Exclude<ReportTemplateId, 'report.v1' | 'progress.v1'>, CodingTemplate>

function fieldPath(path: readonly PropertyKey[]): string {
  const joined = path
    .map((part) => (typeof part === 'number' ? `[${part}]` : `.${String(part)}`))
    .join('')
  return joined.replace(/^\./, '') || 'report'
}

const named = (issues: readonly { path: PropertyKey[]; message: string }[], under: string[] = []) =>
  issues.map(({ path, message }) => ({ path: fieldPath([...under, ...path]), message }))

function refused(errors: readonly ViewValidationError[]): AdaptedReport {
  return {
    ok: false,
    errors: errors.slice(0, MAX_REPORTED_ERRORS).map(({ path, message }) => ({
      path: path.slice(0, 200),
      message: message.slice(0, 400)
    }))
  }
}

function adaptCoding(
  raw: Record<string, unknown>,
  template: keyof typeof CODING_TEMPLATES,
  recorded: RecordedChecks,
  standing: RequestStanding | null,
  asks: boolean
): AdaptedReport {
  const envelope = codingEnvelopeSchema.safeParse(raw)
  if (!envelope.success) {
    return refused(named(envelope.error.issues))
  }
  const { title, data } = envelope.data
  const draw = (asked: boolean) => CODING_TEMPLATES[template](data, recorded, standing, asked)
  const asking = asks ? adaptAsking(template, title, draw) : null
  return asking ?? adaptDrawn(template, title, draw(false))
}

/** The report with its question as a form, or null when a view can't put it. */
function adaptAsking(
  template: ReportTemplateId,
  title: string,
  draw: (asked: boolean) => DrawnTemplate
): AdaptedReport | null {
  const first = draw(true)
  const forms = first.ok && first.decision ? decisionForms(first.decision) : []
  for (const { interaction, nodes: form, saysQuestion } of forms) {
    // A form that can't say the question leaves it to the report above it.
    const drawn = saysQuestion ? first : draw(false)
    if (!drawn.ok || proseProblems(drawn.summary).length > 0) {
      return null
    }
    const { summary, nodes, decision, asksForChecks } = drawn
    const root = { type: 'stack', children: [...nodes, ...form] }
    const checked = checkViewSpec({ title, interaction, root }, { interaction: true })
    if (checked.ok) {
      return {
        ok: true,
        template,
        summary,
        spec: checked.spec,
        decision,
        asks: true,
        asksForChecks
      }
    }
  }
  return null
}

/** A run the agent opened in a chat that has no message to answer. */
const NO_REQUEST: RequestStanding = { agent: 'working', delegated: [], ended: 'no-request' }

function adaptProgress(
  raw: Record<string, unknown>,
  recorded: RecordedChecks,
  standing: RequestStanding | null
): AdaptedReport {
  const envelope = progressEnvelopeSchema.safeParse(raw)
  return envelope.success
    ? adaptDrawn('progress.v1', envelope.data.title, progressV1(recorded, standing ?? NO_REQUEST))
    : refused(named(envelope.error.issues))
}

function adaptDrawn(
  template: ReportTemplateId,
  title: string,
  drawn: DrawnTemplate
): AdaptedReport {
  if (!drawn.ok) {
    return refused(named(drawn.issues, ['data']))
  }
  const { summary, nodes, decision, asksForChecks } = drawn
  const problems = proseProblems(summary)
  const checked = checkViewSpec({ title, root: { type: 'stack', children: nodes } })
  return checked.ok && problems.length === 0
    ? { ok: true, template, summary, spec: checked.spec, decision, asks: false, asksForChecks }
    : refused(
        [...problems, ...(checked.ok ? [] : checked.errors.map(({ message }) => message))].map(
          (message) => ({ path: 'data', message })
        )
      )
}

/** The view and summary of a report an agent wrote, or what is wrong with each of its fields.
 *  `recorded` is what Quirky knows of the chat's checks, for the templates that name some, and
 *  `standing` of the request a card is kept current for. With `asks` the view also asks for the choice
 *  its rows offer, where a view can. */
export function adaptReport(
  raw: unknown,
  recorded: RecordedChecks = null,
  standing: RequestStanding | null = null,
  asks = false
): AdaptedReport {
  if (!isPlainObject(raw)) {
    return refused([{ path: 'report', message: 'must be an object' }])
  }
  const bytes = utf8Length(JSON.stringify(raw))
  if (bytes > PRESENT_REPORT_LIMITS.bytes) {
    const most = PRESENT_REPORT_LIMITS.bytes
    return refused([{ path: 'report', message: `is ${bytes} bytes; the limit is ${most}` }])
  }
  const template = reportTemplate(raw)
  if (template === 'progress.v1') {
    return adaptProgress(raw, recorded, standing)
  }
  if (template !== 'report.v1') {
    return adaptCoding(raw, template, recorded, standing, asks)
  }
  const envelope = envelopeSchema.safeParse(raw)
  if (!envelope.success) {
    return refused(named(envelope.error.issues))
  }
  const { title, summary } = envelope.data
  const problems = [
    ...recordClaims(title, 'title'),
    ...recordClaims(summary, 'summary'),
    ...proseProblems(summary).map((message) => ({ path: 'summary', message }))
  ]
  const drawn = reportV1(envelope.data)
  if (problems.length > 0 || !('spec' in drawn)) {
    return refused([...problems, ...('errors' in drawn ? drawn.errors : [])])
  }
  const checked = checkViewSpec(drawn.spec)
  return checked.ok
    ? {
        ok: true,
        template,
        summary,
        spec: checked.spec,
        decision: null,
        asks: false,
        asksForChecks: false
      }
    : refused(checked.errors.map(({ message }) => ({ path: 'report', message })))
}
