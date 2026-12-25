import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

/** Enough for the turns and reviews someone still has open. Older ones are asked for again. */
const MAX_CONTEXTS = 500

const bodyRow = z.object({ body: z.string() })
const projectRow = z.object({ project: z.string() })

/** Keeps what a turn or review asked about, so a panel can be opened, and restored, by ID alone. */
export class ReviewContextTable {
  constructor(private readonly db: DatabaseSync) {}

  save(projectKey: string, id: string, body: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO review_contexts (id, project_key, body, used_at) VALUES (?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET used_at = excluded.used_at`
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

  /** Answers how many projects lost their contexts. */
  purge(approved: (projectKey: string) => boolean): number {
    const revoked = this.db
      .prepare('SELECT DISTINCT project_key AS project FROM review_contexts')
      .all()
      .map((row) => projectRow.parse(row).project)
      .filter((project) => !approved(project))
    for (const project of revoked) {
      this.db.prepare('DELETE FROM review_contexts WHERE project_key = ?').run(project)
    }
    return revoked.length
  }
}
