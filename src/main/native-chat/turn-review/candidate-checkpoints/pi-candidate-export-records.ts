// Disposable copies of Pi candidates, on the same chat journal database as the candidates
// themselves: where each copy sits, which held tree it came from, and whether it is gone. A
// copy is stored before it is handed out, so cleanup still finds it after a restart.

import { z } from 'zod'
import type { JournalHostDatabase } from '../../agent-session-journal/journal-host-database'
import type { CandidateKey } from './pi-candidate-checkpoint-records'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_pi_candidate_exports (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  objective_revision TEXT NOT NULL,
  candidate_seq INTEGER NOT NULL,
  folder TEXT NOT NULL,
  export_path TEXT NOT NULL,
  git_common_dir TEXT NOT NULL,
  held_ref TEXT NOT NULL,
  held_commit TEXT NOT NULL,
  at INTEGER NOT NULL,
  cleaned_at INTEGER
);
`

/** One disposable copy of a candidate, kept on the host until it is cleaned up. */
export type StoredCandidateExport = {
  id: string
  sessionId: string
  workspaceId: string
  objectiveRevision: string
  candidateSeq: number
  folder: string
  path: string
  gitCommonDir: string
  heldRef: string
  heldCommit: string
  at: number
  cleanedAt: number | null
}

type NewCandidateExport = Omit<StoredCandidateExport, 'at' | 'cleanedAt'>

const ExportRowSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  workspace_id: z.string(),
  objective_revision: z.string(),
  candidate_seq: z.number(),
  folder: z.string(),
  export_path: z.string(),
  git_common_dir: z.string(),
  held_ref: z.string(),
  held_commit: z.string(),
  at: z.number(),
  cleaned_at: z.number().nullable()
})

function storedExport(value: unknown): StoredCandidateExport {
  const row = ExportRowSchema.parse(value)
  return {
    id: row.id,
    sessionId: row.session_id,
    workspaceId: row.workspace_id,
    objectiveRevision: row.objective_revision,
    candidateSeq: row.candidate_seq,
    folder: row.folder,
    path: row.export_path,
    gitCommonDir: row.git_common_dir,
    heldRef: row.held_ref,
    heldCommit: row.held_commit,
    at: row.at,
    cleanedAt: row.cleaned_at
  }
}

export class PiCandidateCheckpointExports {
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

  /** Stores one disposable export before its copy is handed out. Throws when unwritable. */
  addExport(candidateExport: NewCandidateExport): StoredCandidateExport {
    const database = this.open()
    if (!database) {
      throw new Error('the chat journal database takes no writes')
    }
    const at = this.now()
    database.transaction((db) => {
      db.prepare(
        `INSERT INTO journal_pi_candidate_exports
         (id, session_id, workspace_id, objective_revision, candidate_seq, folder, export_path,
          git_common_dir, held_ref, held_commit, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        candidateExport.id,
        candidateExport.sessionId,
        candidateExport.workspaceId,
        candidateExport.objectiveRevision,
        candidateExport.candidateSeq,
        candidateExport.folder,
        candidateExport.path,
        candidateExport.gitCommonDir,
        candidateExport.heldRef,
        candidateExport.heldCommit,
        at
      )
    })
    return { ...candidateExport, at, cleanedAt: null }
  }

  /** Every export of one objective revision, oldest first, cleaned-up ones included. */
  exportsOf(key: CandidateKey): StoredCandidateExport[] {
    const rows =
      this.open()
        ?.db.prepare(
          `SELECT * FROM journal_pi_candidate_exports
           WHERE session_id=? AND workspace_id=? AND objective_revision=? ORDER BY at ASC, id ASC`
        )
        .all(key.sessionId, key.workspaceId, key.objectiveRevision) ?? []
    return rows.map(storedExport)
  }

  exportById(sessionId: string, id: string): StoredCandidateExport | null {
    const row = this.open()
      ?.db.prepare('SELECT * FROM journal_pi_candidate_exports WHERE session_id=? AND id=?')
      .get(sessionId, id)
    return row ? storedExport(row) : null
  }

  markExportCleaned(id: string): void {
    const database = this.open()
    if (!database) {
      throw new Error('the chat journal database takes no writes')
    }
    database.transaction((db) => {
      db.prepare(
        'UPDATE journal_pi_candidate_exports SET cleaned_at=? WHERE id=? AND cleaned_at IS NULL'
      ).run(this.now(), id)
    })
  }

  /** Drops a purged chat's exports. */
  forget(sessionId: string): void {
    this.open()
      ?.db.prepare('DELETE FROM journal_pi_candidate_exports WHERE session_id=?')
      .run(sessionId)
  }
}
