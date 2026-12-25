import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { orMissing, titleOf } from './captured-records'
import { requireDecision } from './issues-decisions'
import { findSubjectUid } from './issues-lookup'
import { requireIssue } from './issues-row-mapping'

const exportedRecord = z.strictObject({
  type: z.enum(['issue', 'decision']),
  id: z.string().min(1).max(256)
})

/** The host refuses a larger answer, and the plugin that asked could not say why. */
const MAX_ANSWER_BYTES = 65_536

type ExportedRecord =
  | { state: 'found'; title: string; revision: string; text: string }
  | { state: 'missing' }
  | { state: 'too_large' }

type Section = [heading: string, body: string]
/** The headings are always there and in one order, so the same record always reads the same. */
const written = (title: string, status: string, sections: Section[]) =>
  [
    `Title: ${title}\nStatus: ${status}`,
    ...sections.map(([heading, body]) => `${heading}:\n${body}`)
  ].join('\n\n')

function writeOut(db: DatabaseSync, uid: string, type: 'issue' | 'decision') {
  if (type === 'issue') {
    const issue = requireIssue(db, uid)
    const text = written(issue.title, issue.status, [['Description', issue.description]])
    return { record: issue, text }
  }
  const record = requireDecision(db, uid)
  const text = written(record.title, record.status, [
    ['Context', record.context],
    ['Decision', record.decision],
    ['Consequences', record.consequences]
  ])
  return { record, text }
}

/** Answers `captures.export`: what a record says now. It names no people, times or activity. */
export function exportRecord(db: DatabaseSync, projectKey: string, input: unknown): ExportedRecord {
  const { type, id } = exportedRecord.parse(input)
  return orMissing(() => {
    const { record, text } = writeOut(db, findSubjectUid(db, id, [projectKey], type), type)
    const answer = {
      state: 'found' as const,
      title: titleOf(record),
      revision: String(record.revision),
      text
    }
    return Buffer.byteLength(JSON.stringify(answer)) <= MAX_ANSWER_BYTES
      ? answer
      : { state: 'too_large' }
  })
}
