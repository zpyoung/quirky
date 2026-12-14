import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { referenceSchema } from './issue-exchange'
import { openStore } from './profile.mjs'
import { findSubjectUid } from './issues-lookup'
import { ISSUE_STATUSES } from './issue-types'

const status = z.object({ id: z.string(), status: z.enum(ISSUE_STATUSES) })
const subject = z.strictObject({ id: z.string().min(1).max(128) })

export async function avatarExport(
  context: Context,
  method: 'recent' | 'inspect',
  input: unknown,
  disposed: () => boolean
) {
  const caller = context.invocation
  if (
    disposed() ||
    caller?.kind !== 'avatar' ||
    caller.subject !== 'avatar' ||
    caller.projectKeys.length !== 1
  ) {
    throw new Error('scope_denied')
  }
  const key = caller.projectKeys[0]
  if (!key || !(await context.projects.catalog()).approved.includes(key)) {
    throw new Error('scope_denied')
  }
  const { path, generation } = await context.profile.directory()
  if (!generation || disposed()) {
    throw new Error('stale_generation')
  }
  const db = openStore(path, { readOnly: true })
  try {
    if (method === 'recent') {
      z.strictObject({}).parse(input)
      const rows = db
        .prepare(`SELECT p.prefix||'-'||i.number AS id, i.status
        FROM issues i JOIN projects p USING(project_key)
        WHERE i.project_key=? ORDER BY i.last_touched_at DESC, i.number DESC LIMIT 100`)
        .all(key)
      return z.array(status).max(100).parse(rows)
    }
    const uid = findSubjectUid(db, subject.parse(input).id, [key], 'issue')
    const row = db
      .prepare(`SELECT p.prefix||'-'||i.number AS id, i.status, i.title, i.revision
      FROM issues i JOIN projects p USING(project_key) WHERE i.project_key=? AND i.uid=?`)
      .get(key, uid)
    return JSON.stringify(
      status
        .extend({
          title: z.string().transform((value) => value.slice(0, 1024)),
          revision: z.number().int()
        })
        .parse(row)
    )
  } finally {
    db.close()
  }
}

// Project only the identifiers needed to continue an edit. A mutation cannot retrieve history.
const reference = z.object(referenceSchema.shape)
const actionResult = z.union([
  z.object({ issue: reference }),
  z.object({
    kind: z.literal('duplicates'),
    matches: z.array(z.object({ issue: reference, possibleRegression: z.boolean() }))
  })
])

export function avatarActionResult(result: unknown) {
  return actionResult.parse(result)
}
