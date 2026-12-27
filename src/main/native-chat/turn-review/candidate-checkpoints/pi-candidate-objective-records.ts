// Explicit objectives the owner set for one chat's candidate checkpoints, on the same chat
// journal database as the candidates themselves. The assigned revision never reuses a revision
// string candidates or restores were already recorded under, so a bucket written before this
// table existed cannot be inherited as the new objective.

import { z } from 'zod'
import { piCandidateObjectiveRevision } from '../../../../shared/pi-candidate-checkpoint'
import type { JournalHostDatabase } from '../../agent-session-journal/journal-host-database'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_pi_candidate_objectives (
  session_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  objective_revision TEXT NOT NULL,
  label TEXT,
  allowed_paths TEXT,
  at INTEGER NOT NULL,
  UNIQUE (session_id, workspace_id, seq),
  UNIQUE (session_id, workspace_id, objective_revision)
);
`

/** Objectives a chat keeps listed; the newest ones, current always among them. */
export const OBJECTIVES_LIST_LIMIT = 50

export type StoredObjective = {
  sessionId: string
  workspaceId: string
  seq: number
  objectiveRevision: string
  label: string | null
  allowedPaths: string[]
  at: number
}

const AllowedPathsSchema = z.array(z.string())

const ObjectiveRowSchema = z.object({
  session_id: z.string(),
  workspace_id: z.string(),
  seq: z.number(),
  objective_revision: z.string(),
  label: z.string().nullable(),
  allowed_paths: z.string().nullable().optional(),
  at: z.number()
})

function storedObjective(value: unknown): StoredObjective {
  const row = ObjectiveRowSchema.parse(value)
  const allowedPaths =
    row.allowed_paths === null || row.allowed_paths === undefined
      ? []
      : AllowedPathsSchema.parse(JSON.parse(row.allowed_paths))
  return {
    sessionId: row.session_id,
    workspaceId: row.workspace_id,
    seq: row.seq,
    objectiveRevision: row.objective_revision,
    label: row.label,
    allowedPaths,
    at: row.at
  }
}

export class PiCandidateCheckpointObjectives {
  private prepared: JournalHostDatabase['db'] | null = null

  constructor(
    private readonly database: () => JournalHostDatabase,
    private readonly now: () => number = Date.now
  ) {}

  private open(): JournalHostDatabase | null {
    const database = this.database()
    if (database.readOnly || database.isClosed) {
      return null
    }
    if (this.prepared !== database.db) {
      database.db.exec(SCHEMA)
      const columnNames = database.db
        .prepare(`PRAGMA table_info(journal_pi_candidate_objectives)`)
        .all()
        .map((row) => z.object({ name: z.string() }).parse(row).name)
      if (!columnNames.includes('allowed_paths')) {
        database.db.exec(
          `ALTER TABLE journal_pi_candidate_objectives ADD COLUMN allowed_paths TEXT`
        )
      }
      this.prepared = database.db
    }
    return database
  }

  /** Whether this store can be read at all; false is unavailable, never an empty history. */
  canRead(): boolean {
    return this.open() !== null
  }

  /** The newest explicit objective for this chat and workspace, backed by the unique
   *  (session, workspace, seq) index. */
  currentObjective(key: { sessionId: string; workspaceId: string }): StoredObjective | null {
    const row = this.open()
      ?.db.prepare(
        `SELECT * FROM journal_pi_candidate_objectives
         WHERE session_id=? AND workspace_id=? ORDER BY seq DESC LIMIT 1`
      )
      .get(key.sessionId, key.workspaceId)
    return row ? storedObjective(row) : null
  }

  /** Explicit objectives, oldest first, bounded to the newest `limit` rows. */
  listObjectives(
    key: { sessionId: string; workspaceId: string },
    limit: number = OBJECTIVES_LIST_LIMIT
  ): StoredObjective[] {
    const rows =
      this.open()
        ?.db.prepare(
          `SELECT * FROM journal_pi_candidate_objectives
           WHERE session_id=? AND workspace_id=? ORDER BY seq DESC LIMIT ?`
        )
        .all(key.sessionId, key.workspaceId, limit)
        .map(storedObjective) ?? []
    return rows.toReversed()
  }

  /**
   * Appends the next explicit objective only when `expectedRevision` is still current: the
   * newest-row read, the compare and the insert run in one transaction, so a concurrent
   * advance cannot slip between them. Returns null when the expectation is stale. The
   * assigned revision never reuses a revision string candidates or restores were already
   * recorded under. Throws when unwritable.
   */
  addObjectiveIfCurrent(
    key: { sessionId: string; workspaceId: string },
    expectedRevision: string,
    label: string | null,
    allowedPaths: readonly string[] = []
  ): StoredObjective | null {
    const database = this.open()
    if (!database) {
      throw new Error('the chat journal database takes no writes')
    }
    return database.transaction((db) => {
      const newestRow = db
        .prepare(
          `SELECT * FROM journal_pi_candidate_objectives
           WHERE session_id=? AND workspace_id=? ORDER BY seq DESC LIMIT 1`
        )
        .get(key.sessionId, key.workspaceId)
      const current = newestRow
        ? storedObjective(newestRow).objectiveRevision
        : piCandidateObjectiveRevision()
      if (current !== expectedRevision) {
        return null
      }
      const nextRow = db
        .prepare(
          `SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM journal_pi_candidate_objectives
           WHERE session_id=? AND workspace_id=?`
        )
        .get(key.sessionId, key.workspaceId)
      let seq = Number(nextRow?.next ?? 1)
      // Candidate and restore tables may not exist on a fresh database; an absent table holds
      // no recorded revision, so it cannot collide.
      const tableName = z.object({ name: z.string() })
      const tables = new Set(
        db
          .prepare(
            `SELECT name FROM sqlite_master WHERE type='table'
             AND name IN ('journal_pi_candidates', 'journal_pi_candidate_restores')`
          )
          .all()
          .map((row) => tableName.parse(row).name)
      )
      const taken = (revision: string): boolean => {
        const checks: string[] = []
        const values: string[] = []
        for (const table of ['journal_pi_candidates', 'journal_pi_candidate_restores'] as const) {
          if (tables.has(table)) {
            checks.push(
              `SELECT 1 FROM ${table} WHERE session_id=? AND workspace_id=? AND objective_revision=?`
            )
            values.push(key.sessionId, key.workspaceId, revision)
          }
        }
        checks.push(
          'SELECT 1 FROM journal_pi_candidate_objectives WHERE session_id=? AND workspace_id=? AND objective_revision=?'
        )
        values.push(key.sessionId, key.workspaceId, revision)
        return Boolean(db.prepare(checks.join(' UNION ALL ')).get(...values))
      }
      let revision = `host-obj-${seq}`
      while (taken(revision)) {
        seq += 1
        revision = `host-obj-${seq}`
      }
      const at = this.now()
      db.prepare(
        `INSERT INTO journal_pi_candidate_objectives
         (session_id, workspace_id, seq, objective_revision, label, allowed_paths, at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        key.sessionId,
        key.workspaceId,
        seq,
        revision,
        label,
        allowedPaths.length > 0 ? JSON.stringify(allowedPaths) : null,
        at
      )
      return {
        sessionId: key.sessionId,
        workspaceId: key.workspaceId,
        seq,
        objectiveRevision: revision,
        label,
        allowedPaths: [...allowedPaths],
        at
      }
    })
  }

  /** Drops a purged chat's objectives. */
  forget(sessionId: string): void {
    this.open()
      ?.db.prepare('DELETE FROM journal_pi_candidate_objectives WHERE session_id=?')
      .run(sessionId)
  }
}
