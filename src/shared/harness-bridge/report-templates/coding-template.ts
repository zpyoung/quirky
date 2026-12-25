// What every coding template shares: its data is checked, the evidence around it is drawn the same
// way, and the view and its text come from the same values.

import type { z } from 'zod'
import { isPlainObject } from '../../view-spec/view-spec-check-state'
import type { ViewNode } from '../../view-spec/view-spec-types'
import { plainTextMarkdown } from '../report-plain-text'
import { anyOutOfDate, checkRows, type RecordedChecks } from './recorded-checks'
import { updatesRow, type RequestStanding } from './request-progress'
import { calloutNodes, listNode, type TemplateEvidence } from './template-fields'

/** One question the shown rows answer, for a surface that can take a reply. */
export type DecisionDescriptor = {
  v: 1
  /** How many options an answer may name. */
  choose: 'one' | 'many'
  question: string
  revision: string | null
  /** The rows a person can see. `needs` are options that have to be chosen as well. */
  options: { id: string; label: string; needs: string[] }[]
  recommended: string | null
  /** Rows that are not shown, so no answer covers them. */
  omitted: number
}

/** What one template makes of its own rows. */
export type TemplateRows = {
  /** What a reader needs first, a sentence each. */
  lead: string[]
  nodes: ViewNode[]
  /** The rows in words. */
  text: string[]
  decision: Omit<DecisionDescriptor, 'v' | 'revision'> | null
}

export type DrawnTemplate =
  | {
      ok: true
      nodes: ViewNode[]
      summary: string
      decision: DecisionDescriptor | null
      asksForChecks: boolean
    }
  | { ok: false; issues: { path: PropertyKey[]; message: string }[] }

/** `standing` is there for a card that Quirky keeps current, and null for a report that stays.
 *  `asks` says that a form below the rows puts the question, so nothing else repeats it. */
export type CodingTemplate = (
  data: unknown,
  recorded: RecordedChecks,
  standing: RequestStanding | null,
  asks: boolean
) => DrawnTemplate

const CAUTIONS = {
  partial: 'Partial: not everything could be read, so something may be missing here.',
  stale: 'Out of date: this describes an earlier version of the code.',
  unavailable: 'Not available: the evidence this needs can’t be read any more.'
} as const
const CHECKED_OTHER_FILES =
  'Out of date: a check named here last ran on other files than the ones there are now.'

const bullets = (texts: readonly string[]): string[] =>
  texts.length === 0 ? [] : [texts.map((text) => `- ${plainTextMarkdown(text)}`).join('\n')]

const titledBullets = (title: string, texts: readonly string[]): string[] =>
  bullets(texts).map((list) => `${title}:\n\n${list}`)

function sourceRows({ revision, baseRevision, coverage, checks }: TemplateEvidence) {
  const verified =
    checks.length > 0 ? 'only recorded checks come from Quirky' : 'Quirky didn’t verify it'
  return [
    { key: 'Reported by', value: `the agent; ${verified}` },
    { key: 'Revision', value: revision ?? 'not given' },
    ...(baseRevision ? [{ key: 'Compared with', value: baseRevision }] : []),
    { key: 'Evidence', value: coverage ?? 'completeness not stated' }
  ]
}

/** Models write null for what they don't know, which is what leaving a field out says. */
function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withoutNulls)
  }
  return isPlainObject(value)
    ? Object.fromEntries(
        Object.entries(value).flatMap(([key, each]) =>
          each === null ? [] : [[key, withoutNulls(each)]]
        )
      )
    : value
}

export function codingTemplate<T extends TemplateEvidence>(
  schema: z.ZodType<T>,
  drawRows: (data: T, asks: boolean) => TemplateRows
): CodingTemplate {
  return (raw, recorded, standing, asks) => {
    const read = schema.safeParse(withoutNulls(raw))
    if (!read.success) {
      return { ok: false, issues: read.error.issues }
    }
    const { coverage, risks, gaps, checks, revision } = read.data
    const rows = drawRows(read.data, asks)
    const caution =
      coverage && coverage !== 'complete'
        ? [CAUTIONS[coverage]]
        : standing && anyOutOfDate(checks, recorded)
          ? [CHECKED_OTHER_FILES]
          : []
    const judged = checkRows(checks, recorded)
    const source = [...sourceRows(read.data), ...(standing ? [updatesRow(standing)] : [])]
    return {
      ok: true,
      asksForChecks: checks.length > 0,
      nodes: [
        ...calloutNodes('caution', 'warn', caution),
        ...rows.nodes,
        ...listNode('risks', 'Risks', risks),
        ...listNode('gaps', 'Not covered', gaps),
        ...(judged.length > 0
          ? [
              {
                type: 'section' as const,
                id: 'checks',
                props: { title: 'Checks' },
                children: [{ type: 'status-list' as const, props: { items: judged } }]
              }
            ]
          : []),
        { type: 'kv', id: 'source', props: { items: source } }
      ],
      summary: [
        ...[...rows.lead, ...caution].map(plainTextMarkdown),
        ...bullets(rows.text),
        ...titledBullets('Risks', risks),
        ...titledBullets('Not covered', gaps),
        ...titledBullets(
          'Checks',
          judged.map(({ label, detail }) => `${label} — ${detail}`)
        ),
        plainTextMarkdown(source.map(({ key, value }) => `${key}: ${value}`).join('. '))
      ].join('\n\n'),
      decision: rows.decision && { v: 1, revision: revision ?? null, ...rows.decision }
    }
  }
}
