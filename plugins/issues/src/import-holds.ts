import { z } from 'zod'
import type { IssueStore } from './issue-store'
import { IssuesError } from './issues-error'
import { upsertLink } from './issues-relations'
import { readText, requireIssue } from './issues-row-mapping'

const projectKey = z.string().min(1)
const list = z.strictObject({ projectKey, after: z.number().int().nonnegative().default(0) })
const resolution = z
  .strictObject({
    projectKey,
    category: z.enum(['run', 'reservation']),
    identity: z.string().min(1),
    revision: z.number().int().nonnegative(),
    outcome: z.enum(['not-started', 'finished']),
    reference: z.string().trim().max(512)
  })
  .refine((value) => (value.outcome === 'finished' ? !!value.reference : !value.reference))

export function inspectHolds(store: IssueStore, key: string, input: unknown) {
  const request = list.parse(input)
  if (request.projectKey !== key) {
    throw new Error('scope_denied')
  }
  const db = store.connection()
  const setup = db.prepare('SELECT receipt FROM setup WHERE singleton=1').get()
  if (!setup) {
    throw new Error('Owner setup required')
  }
  // The full receipt contains the approval, checksums and counts across *all* projects.
  const { migration, completedAt, profile, fingerprint, sourceVersion, targetVersion } = JSON.parse(
    readText(setup, 'receipt')
  )
  const rows = db
    .prepare(`SELECT h.rowid AS cursor,h.identity,h.category,i.revision,i.title,
     p.prefix || '-' || i.number AS id,
     CASE h.category WHEN 'run' THEN json_extract(w.previous_json,'$.state')
       ELSE json_extract(w.previous_json,'$.ref') END AS prior
     FROM import_holds h JOIN workflow_review w USING (category,identity)
       JOIN issues i ON i.uid=h.issue_uid JOIN projects p ON p.project_key=i.project_key
     WHERE i.project_key=? AND h.resolved_at IS NULL AND h.rowid>? ORDER BY h.rowid LIMIT 26`)
    .all(key, request.after)
  return {
    receipt: {
      migration,
      completedAt,
      profile: profile.slice(0, 12),
      fingerprint: fingerprint?.slice(0, 12) ?? null,
      sourceVersion: sourceVersion ?? null,
      targetVersion
    },
    records: rows.slice(0, 25),
    more: rows.length > 25
  }
}

// Resolving a hold records what the owner verified elsewhere. Never revive a
// historical offer, approval, launcher, or reservation, even on a repeated request.
export function resolveHold(store: IssueStore, key: string, subject: string, input: unknown) {
  const { projectKey, category, identity, revision, outcome, reference } = resolution.parse(input)
  if (projectKey !== key) {
    throw new Error('scope_denied')
  }
  return store.write(Date.now(), (scope) => {
    const row = scope.db
      .prepare(`SELECT i.uid,i.revision FROM import_holds h JOIN issues i ON i.uid=h.issue_uid
 WHERE h.category=? AND h.identity=? AND h.resolved_at IS NULL AND i.project_key=?`)
      .get(category, identity, key)
    if (!row || row.revision !== revision) {
      throw new IssuesError(
        'conflict',
        'The issue or review changed. Refresh and check the outcome again.'
      )
    }
    const uid = readText(row, 'uid')
    if (outcome === 'finished') {
      scope.noteIssue(uid)
      upsertLink(
        scope,
        requireIssue(scope.db, uid),
        { kind: 'external', provider: 'import-review', reference },
        { kind: 'human' }
      )
    }
    scope.db
      .prepare(`UPDATE import_holds SET resolved_at=?,resolved_by=?,outcome=?,reference=?
 WHERE category=? AND identity=? AND issue_uid=? AND resolved_at IS NULL`)
      .run(scope.now, subject, outcome, reference || null, category, identity, uid)
    scope.touch(key)
    return { resolved: true }
  }).value
}
