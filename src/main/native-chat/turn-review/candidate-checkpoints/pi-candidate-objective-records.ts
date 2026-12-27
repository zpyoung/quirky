// Explicit objectives the owner set for one chat's candidate checkpoints, on the same chat
// journal database as the candidates themselves. The assigned revision never reuses a revision
// string candidates or restores were already recorded under, so a bucket written before this
// table existed cannot be inherited as the new objective.

import { z } from 'zod'
import type { JournalHostDatabase } from '../../agent-session-journal/journal-host-database'

// The full checkpoint schema, mirrors of the tables in pi-candidate-checkpoint-records: the
// collision check below reads candidates and restores, so it must work on a fresh database
// where no candidate operation has created them yet. Every statement is idempotent.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_pi_candidates (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  objective_revision TEXT NOT NULL,
  seq INTEGER NOT NULL,
  folder TEXT NOT NULL,
  root_identity TEXT NOT NULL,
  input TEXT,
  held_ref TEXT,
  git_common_dir TEXT,
  edit_position INTEGER NOT NULL,
  restored_from INTEGER,
  verification_json TEXT,
  released_at INTEGER,
  at INTEGER NOT NULL,
  UNIQUE (session_id, workspace_id, objective_revision, seq)
);
CREATE TABLE IF NOT EXISTS journal_pi_candidate_objectives (
  session_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  objective_revision TEXT NOT NULL,
  label TEXT,
  at INTEGER NOT NULL,
  UNIQUE (session_id, workspace_id, seq),
  UNIQUE (session_id, workspace_id, objective_revision)
);
CREATE TABLE IF NOT EXISTS journal_pi_candidate_restores (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  preview_id TEXT NOT NULL,
  candidate_seq INTEGER NOT NULL,
  workspace_id TEXT NOT NULL,
  objective_revision TEXT NOT NULL,
  folder TEXT NOT NULL,
  state TEXT NOT NULL,
  changes TEXT NOT NULL,
  files TEXT NOT NULL,
  failure TEXT,
  at INTEGER NOT NULL,
  UNIQUE (session_id, operation_id)
);
CREATE TABLE IF NOT EXISTS journal_pi_candidate_restore_backups (
  restore_id INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  bytes BLOB NOT NULL,
  PRIMARY KEY (restore_id, sha256)
);
CREATE INDEX IF NOT EXISTS journal_pi_candidates_key
  ON journal_pi_candidates (session_id, workspace_id, objective_revision, seq);
`

export type StoredObjective = {
  sessionId: string
  workspaceId: string
  seq: number
  objectiveRevision: string
  label: string | null
  at: number
}

const ObjectiveRowSchema = z.object({
  session_id: z.string(),
  workspace_id: z.string(),
  seq: z.number(),
  objective_revision: z.string(),
  label: z.string().nullable(),
  at: z.number()
})

function storedObjective(value: unknown): StoredObjective {
  const row = ObjectiveRowSchema.parse(value)
  return {
    sessionId: row.session_id,
    workspaceId: row.workspace_id,
    seq: row.seq,
    objectiveRevision: row.objective_revision,
    label: row.label,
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
      this.prepared = database.db
    }
    return database
  }

  /** Explicit objectives the owner set for this chat and workspace, oldest first. */
  listObjectives(key: { sessionId: string; workspaceId: string }): StoredObjective[] {
    return (
      this.open()
        ?.db.prepare(
          `SELECT * FROM journal_pi_candidate_objectives
           WHERE session_id=? AND workspace_id=? ORDER BY seq ASC`
        )
        .all(key.sessionId, key.workspaceId)
        .map(storedObjective) ?? []
    )
  }

  /**
   * Appends the owner's next explicit objective. The assigned revision never reuses a revision
   * string candidates or restores were already recorded under, so a bucket written before this
   * table existed cannot be inherited as the new objective. Throws when unwritable.
   */
  addObjective(
    key: { sessionId: string; workspaceId: string },
    label: string | null
  ): StoredObjective {
    const database = this.open()
    if (!database) {
      throw new Error('the chat journal database takes no writes')
    }
    return database.transaction((db) => {
      const row = db
        .prepare(
          `SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM journal_pi_candidate_objectives
           WHERE session_id=? AND workspace_id=?`
        )
        .get(key.sessionId, key.workspaceId)
      let seq = Number(row?.next ?? 1)
      const taken = db.prepare(
        `SELECT 1 AS taken FROM journal_pi_candidates
         WHERE session_id=? AND workspace_id=? AND objective_revision=?
         UNION ALL
         SELECT 1 FROM journal_pi_candidate_restores
         WHERE session_id=? AND workspace_id=? AND objective_revision=?
         UNION ALL
         SELECT 1 FROM journal_pi_candidate_objectives
         WHERE session_id=? AND workspace_id=? AND objective_revision=?`
      )
      let revision = `host-obj-${seq}`
      while (
        taken.get(
          key.sessionId,
          key.workspaceId,
          revision,
          key.sessionId,
          key.workspaceId,
          revision,
          key.sessionId,
          key.workspaceId,
          revision
        )
      ) {
        seq += 1
        revision = `host-obj-${seq}`
      }
      const at = this.now()
      db.prepare(
        `INSERT INTO journal_pi_candidate_objectives
         (session_id, workspace_id, seq, objective_revision, label, at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(key.sessionId, key.workspaceId, seq, revision, label, at)
      return {
        sessionId: key.sessionId,
        workspaceId: key.workspaceId,
        seq,
        objectiveRevision: revision,
        label,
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
