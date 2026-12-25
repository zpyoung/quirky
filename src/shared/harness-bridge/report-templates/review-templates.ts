// `review.v1` lists findings in code. `behavior-review.v1` is its compact variant for changes in what
// the code does. Both put the most serious rows first and count the ones they leave out.

import { z } from 'zod'
import type { ViewNode } from '../../view-spec/view-spec-types'
import { codingTemplate, type TemplateRows } from './coding-template'
import {
  calloutNodes,
  counted,
  eachIdOnce,
  evidenceFields,
  itemId,
  line,
  lines,
  NOT_STATED,
  TEMPLATE_ROWS,
  workspacePath,
  type TemplateEvidence
} from './template-fields'

/** Most serious first. A row nobody rated may be serious, so it stands above the lower ratings. */
const SEVERITIES = ['critical', 'high', 'unrated', 'medium', 'low'] as const

const NO_EVIDENCE = 'no evidence given'

const rowFields = {
  id: itemId,
  severity: z
    .enum(['critical', 'high', 'medium', 'low'])
    .optional()
    .transform((severity) => severity ?? 'unrated'),
  evidence: line.optional()
}
const rowsOf = <T extends { id: string }>(row: z.ZodType<T>) =>
  z.array(row).max(TEMPLATE_ROWS).superRefine(eachIdOnce)
type ReviewRow = { id: string; severity: (typeof SEVERITIES)[number] }

function perSeverity(rows: readonly ReviewRow[]): string {
  return SEVERITIES.flatMap((severity) => {
    const count = rows.filter((row) => row.severity === severity).length
    return count > 0 ? [`${count} ${severity}`] : []
  }).join(', ')
}

function omittedRowsText(
  rows: readonly ReviewRow[],
  unseen: number,
  noun: string,
  where: string
): string[] {
  const total = rows.length + unseen
  const known = [
    ...(rows.length > 0 ? [perSeverity(rows)] : []),
    ...(unseen > 0 ? [`${unseen} the agent only counted`] : [])
  ]
  return total > 0
    ? [`${counted(total, `more ${noun}`)} not listed ${where}: ${known.join(', ')}`]
    : []
}

/** Finding nothing says something only as far as somebody looked. */
function nothingFound(noun: string, coverage: TemplateEvidence['coverage']): string {
  const none = `No ${noun}s are reported`
  switch (coverage) {
    case 'complete':
      return `${none} for what was compared.`
    case 'unavailable':
      return `${none}, because the evidence couldn’t be read. That doesn’t mean there are none.`
    default:
      return `${none} for the part that was compared. That doesn’t mean there are none.`
  }
}

type ReviewParts<Row> = {
  noun: string
  question: string
  most: { shown: number; inText: number }
  nodes: (rows: readonly Row[]) => ViewNode[]
  text: (row: Row) => string
  label: (row: Row) => string
}

function reviewRows<Row extends ReviewRow>(
  items: readonly Row[],
  { omitted, coverage }: Pick<TemplateEvidence, 'omitted' | 'coverage'>,
  { noun, question, most, nodes, text, label }: ReviewParts<Row>
): TemplateRows {
  const rows = items.toSorted(
    (a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity)
  )
  const shown = rows.slice(0, most.shown)
  const total = rows.length + omitted
  const lead =
    total === 0
      ? nothingFound(noun, coverage)
      : `${counted(total, noun)}${rows.length > 0 ? `: ${perSeverity(rows)}` : ''}`
  const more = omittedRowsText(rows.slice(most.shown), omitted, noun, 'here')
  return {
    lead: [lead],
    nodes: [
      ...calloutNodes('total', 'info', [lead]),
      ...(shown.length > 0 ? nodes(shown) : []),
      ...calloutNodes('left-out', 'info', more)
    ],
    text: [
      ...rows.slice(0, most.inText).map(text),
      ...omittedRowsText(rows.slice(most.inText), omitted, noun, 'in this message')
    ],
    decision:
      shown.length === 0
        ? null
        : {
            choose: 'many',
            question,
            options: shown.map((row) => ({ id: row.id, label: label(row), needs: [] })),
            recommended: null,
            omitted: total - shown.length
          }
  }
}

const findings = z.strictObject({
  items: rowsOf(
    z.strictObject({
      ...rowFields,
      label: line,
      file: workspacePath.optional(),
      line: z.int().min(1).optional()
    })
  ),
  ...evidenceFields
})
type Finding = z.infer<typeof findings>['items'][number]

const place = ({ file, line: at }: Finding): string =>
  file ? `${file}${at === undefined ? '' : `:${at}`}` : 'file not known'

// Backticks in the text, or `__init__.py` would lose its underscores as Markdown.
const placeText = (row: Finding): string => (row.file ? `\`${place(row)}\`` : place(row))

const findingName = ({ id, severity, label }: Finding): string => `${id} · ${severity} · ${label}`

export const reviewV1 = codingTemplate(findings, ({ items, ...data }) =>
  reviewRows(items, data, {
    noun: 'finding',
    question: 'Which findings should be fixed?',
    most: { shown: 20, inText: 5 },
    label: ({ label }) => label,
    text: (row) => `${findingName(row)} — ${placeText(row)} — ${row.evidence ?? NO_EVIDENCE}`,
    nodes: (rows) => [
      {
        type: 'table',
        id: 'findings',
        props: {
          columns: ['Finding', 'Where', 'Evidence'],
          rows: rows.map((row) => [findingName(row), place(row), row.evidence ?? NO_EVIDENCE])
        }
      }
    ]
  })
)

const changes = z.strictObject({
  items: rowsOf(
    z.strictObject({
      ...rowFields,
      trigger: line,
      before: line.optional(),
      after: line.optional(),
      unknown: line.optional(),
      tests: lines(4)
    })
  ),
  ...evidenceFields
})

function changeFacts({
  trigger,
  before,
  after,
  unknown,
  evidence,
  tests
}: z.infer<typeof changes>['items'][number]) {
  return [
    { key: 'When', value: trigger },
    { key: 'Before', value: before ?? 'not known' },
    { key: 'After', value: after ?? 'not known' },
    { key: 'Uncertain', value: unknown ?? NOT_STATED },
    { key: 'Evidence', value: evidence ?? NO_EVIDENCE },
    ...tests.map((test) => ({ key: 'Suggested test', value: `${test} (not a result)` }))
  ]
}

export const behaviorReviewV1 = codingTemplate(changes, ({ items, ...data }) =>
  reviewRows(items, data, {
    noun: 'behavior change',
    question: 'Which behavior changes need a follow-up?',
    most: { shown: 8, inText: 3 },
    label: ({ trigger }) => trigger,
    text: (row) =>
      [
        `${row.id} · ${row.severity}`,
        ...changeFacts(row).map(({ key, value }) => `${key}: ${value}`)
      ].join(' — '),
    nodes: (rows) =>
      rows.map((row) => ({
        type: 'section',
        props: { title: `${row.id} · ${row.severity}` },
        children: [{ type: 'kv', props: { items: changeFacts(row) } }]
      }))
  })
)
