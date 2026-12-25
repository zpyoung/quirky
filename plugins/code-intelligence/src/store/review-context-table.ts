import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

/** Enough for the turns and reviews someone still has open. Older ones are asked for again. */
const MAX_CONTEXTS = 500

const bodyRow = z.object({ body: z.string() })
const scopeRow = z.object({ id: z.number(), project: z.string(), workspace: z.string().nullable() })

/** Keeps what a turn or review asked about, so a panel can be opened, and restored, by ID alone. */
export class ReviewContextTable {
  constructor(private readonly db: DatabaseSync) {}

  save(projectKey: string, id: string, body: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO review_contexts (id, project_key, body, used_at) VALUES (?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET body = excluded.body, used_at = excluded.used_at`
      )
      .run(id, projectKey, body, now)
    this.db
      .prepare(
        `DELETE FROM review_contexts WHERE rowid NOT IN
           (SELECT rowid FROM review_contexts ORDER BY used_at DESC, rowid DESC LIMIT ?)`
      )
      .run(MAX_CONTEXTS)
  }

  read(projectKey: string, id: string): unknown {
    const row = this.db
      .prepare('SELECT body FROM review_contexts WHERE project_key = ? AND id = ?')
      .get(projectKey, id)
    return row ? JSON.parse(bodyRow.parse(row).body) : null
  }

  /** Answers how many contexts had lost the grant of their project or their workspace. */
  purge(approval: ReadonlyMap<string, ReadonlySet<string>>): number {
    const revoked = this.db
      .prepare(
        `SELECT rowid AS id, project_key AS project,
           COALESCE(body ->> '$.workspaceId', body ->> '$.index.workspaceId') AS workspace
         FROM review_contexts`
      )
      .all()
      .map((row) => scopeRow.parse(row))
      .filter(({ project, workspace }) => {
        const workspaces = approval.get(project)
        return !workspaces || (workspace !== null && !workspaces.has(workspace))
      })
    const remove = this.db.prepare('DELETE FROM review_contexts WHERE rowid = ?')
    for (const { id } of revoked) {
      remove.run(id)
    }
    return revoked.length
  }
}
