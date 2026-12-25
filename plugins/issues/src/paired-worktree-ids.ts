import { basename } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

/** A worktree ID ends in a path on this host. This one keeps the repository and the folder's name. */
function pairedWorktreeId(worktreeId: string): string {
  const [repoId, path] = worktreeId.split('::')
  return path === undefined ? worktreeId : `${repoId}::${basename(path)}`
}

function renamed(value: unknown, rename: (worktreeId: string) => string): unknown {
  if (Array.isArray(value)) {
    return value.map((one) => renamed(one, rename))
  }
  if (typeof value !== 'object' || value === null) {
    return value
  }
  return Object.fromEntries(
    Object.entries(value).map(([name, child]) => [
      name,
      name === 'worktreeId' && typeof child === 'string' ? rename(child) : renamed(child, rename)
    ])
  )
}

/** Only the IDs change: the device edits an issue's text, so redacting that would save it redacted. */
export function withPairedWorktreeIds(answer: unknown): unknown {
  return renamed(answer, pairedWorktreeId)
}

/** Puts back the recorded IDs, so a device can unlink a worktree or filter by one. */
export function withRecordedWorktreeIds(
  db: DatabaseSync,
  projectKeys: string[],
  input: unknown
): unknown {
  let recorded: string[] | undefined
  const load = () =>
    z.array(z.object({ id: z.string() })).parse(
      db
        .prepare(
          `WITH keys AS (SELECT value AS project_key FROM json_each(?)),
           scoped AS (SELECT uid, worked_by_json FROM issues JOIN keys USING (project_key)),
           used AS (
             SELECT coalesce(l.work_json->>'worktreeId', l.work_json->>'$.session.worktreeId') AS id
               FROM links l JOIN scoped ON scoped.uid = l.issue_uid
             UNION SELECT worked_by_json->>'worktreeId' FROM scoped
             UNION SELECT filter_json->>'worktreeId' FROM saved_views JOIN keys USING (project_key))
           SELECT id FROM used WHERE id IS NOT NULL`
        )
        .all(JSON.stringify(projectKeys))
    )
  return renamed(input, (given) => {
    recorded ??= load().map(({ id }) => id)
    const matches = recorded.filter((id) => pairedWorktreeId(id) === given)
    // Two folders can share a name. Then neither is picked.
    return matches.length === 1 ? matches[0] : given
  })
}
