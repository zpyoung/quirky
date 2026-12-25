import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { DecisionRecord } from './issue-types'
import { requireDecision } from './issues-decisions'
import { IssuesError } from './issues-error'
import { listSavedViews } from './issues-labels-views'
import { findSubjectUid } from './issues-lookup'
import { requireIssue } from './issues-row-mapping'

const capturedRecord = z.strictObject({
  type: z.enum(['issue', 'decision', 'view']),
  id: z.string().min(1).max(256)
})

type HeldRecord =
  | {
      state: 'found'
      title: string
      revision: string
      /** The decision that replaced this one. */
      supersededBy?: { id: string; title: string }
    }
  | { state: 'missing' }

/** A record that isn't in this project is an answer, not an error. */
export function orMissing<T>(find: () => T): T | { state: 'missing' } {
  try {
    return find()
  } catch (error) {
    if (error instanceof IssuesError && error.code === 'not_found') {
      return { state: 'missing' }
    }
    throw error
  }
}

export const titleOf = ({ id, title }: { id: string; title: string }) =>
  `${id} · ${title}`.slice(0, 300)

function successorOf(db: DatabaseSync, projectKey: string, { supersededBy }: DecisionRecord) {
  if (supersededBy === null) {
    return {}
  }
  const uid = findSubjectUid(db, supersededBy, [projectKey], 'decision')
  return { supersededBy: { id: supersededBy, title: titleOf(requireDecision(db, uid)) } }
}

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
  return orMissing(() => {
    const uid = findSubjectUid(db, id, [projectKey], type)
    if (type === 'issue') {
      const issue = requireIssue(db, uid)
      return { state: 'found', title: titleOf(issue), revision: String(issue.revision) }
    }
    const decision = requireDecision(db, uid)
    return {
      state: 'found',
      title: titleOf(decision),
      revision: String(decision.revision),
      ...successorOf(db, projectKey, decision)
    }
  })
}
