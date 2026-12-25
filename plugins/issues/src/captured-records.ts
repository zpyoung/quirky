import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { requireDecision } from './issues-decisions'
import { IssuesError } from './issues-error'
import { listSavedViews } from './issues-labels-views'
import { findSubjectUid } from './issues-lookup'
import { requireIssue } from './issues-row-mapping'

const capturedRecord = z.strictObject({
  type: z.enum(['issue', 'decision', 'view']),
  id: z.string().min(1).max(256)
})

type HeldRecord = { state: 'found'; title: string; revision: string } | { state: 'missing' }

/** Answers `captures.resolve`: what a record of this project is called now, and at which revision. */
export function resolveCapture(db: DatabaseSync, projectKey: string, input: unknown): HeldRecord {
  const { type, id } = capturedRecord.parse(input)
  if (type === 'view') {
    const view = listSavedViews(db, [projectKey]).find((saved) => saved.id === id)
    return view
      ? {
          state: 'found',
          title: view.name,
          // Saved views have no counter, so what a view shows stands in for one.
          revision: createHash('sha256')
            .update(JSON.stringify([view.name, view.filter]))
            .digest('hex')
        }
      : { state: 'missing' }
  }
  try {
    const uid = findSubjectUid(db, id, [projectKey], type)
    const record = type === 'issue' ? requireIssue(db, uid) : requireDecision(db, uid)
    return {
      state: 'found',
      title: `${record.id} · ${record.title}`.slice(0, 300),
      revision: String(record.revision)
    }
  } catch (error) {
    if (error instanceof IssuesError && error.code === 'not_found') {
      return { state: 'missing' }
    }
    throw error
  }
}
