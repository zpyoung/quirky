// The fields coding templates are built from. A text is one bounded line that is refused when it is
// too long, so a template only ever leaves out whole rows and never cuts the words of a condition.

import { z } from 'zod'
import { looksLikeCredential } from '../../credential-like-text'
import type { CalloutProps, ViewNode } from '../../view-spec/view-spec-types'
import { lineProblems } from '../report-plain-text'

const LINE_LENGTH = 240
export const TEMPLATE_ROWS = 200

type Refinement = z.core.$RefinementCtx

const plainLine = (text: string, context: Refinement): void =>
  lineProblems(text).forEach((message) => context.addIssue({ code: 'custom', message }))

export const line = z.string().trim().min(1).max(LINE_LENGTH).superRefine(plainLine)

export const lines = (most: number) => z.array(line).max(most).default([])

/** Names a row for good: it doesn't depend on where the row stands or what its label says. */
export const itemId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/, 'must be 1 to 64 letters, digits or . _ : -')
  .refine((id) => !looksLikeCredential(id), 'looks like it holds a password or key')

/** A place in the workspace, for people to read. Nothing here opens it. */
export const workspacePath = line.refine(
  (path) => !/^[/~]|[\\`]|^[a-z][a-z0-9+.-]*:/i.test(path) && !path.split('/').includes('..'),
  'must be a path inside the workspace, such as src/app.ts'
)

const revision = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/+-]{0,99}$/, 'must be a commit, tag, branch or digest')
  .refine((name) => !looksLikeCredential(name), 'looks like it holds a password or key')

/** Says whose word a report is. `verified` is the part of it that Quirky stands for. */
export const reportedByAgent = (verified = 'Quirky didn’t verify it') => ({
  key: 'Reported by',
  value: `the agent; ${verified}`
})

/** What every template can say about where its content came from. */
export const evidenceFields = {
  revision: revision.optional(),
  baseRevision: revision.optional(),
  coverage: z.enum(['complete', 'partial', 'stale', 'unavailable']).optional(),
  /** Rows the agent left out itself. */
  omitted: z.int().min(0).max(1_000_000).default(0),
  gaps: lines(10),
  risks: lines(8),
  checks: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/, 'must be the id of a check'),
        claim: z.enum(['passed', 'failed', 'not-run']).optional()
      })
    )
    .max(10)
    .superRefine(eachIdOnce)
    .default([])
}
export type TemplateEvidence = z.infer<z.ZodObject<typeof evidenceFields>>

export function eachIdOnce(rows: readonly { id: string }[], context: Refinement): void {
  const seen = new Set<string>()
  rows.forEach(({ id }, at) => {
    if (seen.has(id)) {
      context.addIssue({
        code: 'custom',
        path: [at, 'id'],
        message: `'${id}' is already the id of another row; give each its own`
      })
    }
    seen.add(id)
  })
}

export const NOT_STATED = 'not stated'

export const joined = (texts: readonly string[]): string => texts.join('; ') || NOT_STATED

export const counted = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? '' : 's'}`

/** Says how many rows of a view or a text were left out, if any were. */
export function leftOut(total: number, listed: number, noun: string, where: string): string[] {
  const count = total - listed
  return count > 0 ? [`${counted(count, `more ${noun}`)} not listed ${where}`] : []
}

export const calloutNodes = (id: string, tone: CalloutProps['tone'], texts: string[]): ViewNode[] =>
  texts.map((text) => ({ type: 'callout', id, props: { tone, text } }))

/** A list as a table of one column, which wraps on a narrow screen. */
export function listNode(id: string, heading: string, texts: readonly string[]): ViewNode[] {
  return texts.length === 0
    ? []
    : [{ type: 'table', id, props: { columns: [heading], rows: texts.map((text) => [text]) } }]
}
