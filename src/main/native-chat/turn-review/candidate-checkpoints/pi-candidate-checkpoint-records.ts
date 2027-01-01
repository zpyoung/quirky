// Each Pi candidate checkpoint and restore, on the chat journal database: what was pinned, what a
// restore was about to change, a rescue copy of every file it replaced, and how it ended. The row
// and the copies are stored before the first file is touched, so an exit in the middle can be put
// back and a repeated request answered instead of reapplied. Nothing here names a chat position
// or a budget: restoring files moves neither.

import { z } from 'zod'
import {
  PiCandidateRestoreOutcomeSchema,
  PiCandidateVerificationSchema,
  type PiCandidateRestoreOutcome,
  type PiCandidateRestoreResult,
  type PiCandidateVerification
} from '../../../../shared/pi-candidate-checkpoint'
import type Database from '../../../sqlite/sync-database'
import type { JournalHostDatabase } from '../../agent-session-journal/journal-host-database'
import { PiCandidateCheckpointExports } from './pi-candidate-export-records'
import { PiCandidateCheckpointObjectives } from './pi-candidate-objective-records'
import { sha256OfBackup, type BackedUpChange, type ReadBackup } from '../revert/backed-up-changes'
import {
  BackedUpChangesSchema,
  PutBackFailureSchema,
  type PutBackFailure
} from '../undo/turn-undo-records'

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

/** Rows a chat keeps per objective revision once their files are gone. */
export const CANDIDATE_ROWS_KEPT = 200
/** Candidates whose files are kept besides the baseline, the current and the best verified. */
export const RECENT_CANDIDATES_KEPT = 20

const BOUNDS = {
  /** Restores a chat keeps an answer for. */
  chatRestores: 50,
  /** Rescue copies a chat keeps besides those of its newest restore. */
  chatBytes: 64 * 1024 * 1024
}

export type StoredCandidate = {
  id: number
  sessionId: string
  workspaceId: string
  objectiveRevision: string
  seq: number
  folder: string
  rootIdentity: string
  /** The git tree pinned, or null where there is none to pin (a plain folder). */
  input: string | null
  heldRef: string | null
  gitCommonDir: string | null
  /** EditVersions position when pinned; Pi-proven edits after it are Pi's later work. */
  editPosition: number
  restoredFrom: number | null
  verification: PiCandidateVerification | null
  releasedAt: number | null
  at: number
}

export type CandidateKey = {
  sessionId: string
  workspaceId: string
  objectiveRevision: string
}

export type StoredCandidateRestore = {
  id: number
  sessionId: string
  operationId: string
  previewId: string
  candidateSeq: number
  workspaceId: string
  objectiveRevision: string
  folder: string
  /** `applying`: it started and nothing says how it ended. */
  state: 'applying' | 'applied' | 'put-back'
  changes: BackedUpChange[]
  files: PiCandidateRestoreOutcome[]
  failure: PutBackFailure | null
  at: number
}

type NewCandidate = Omit<StoredCandidate, 'id' | 'seq' | 'at' | 'releasedAt'>
type NewCandidateRestore = Pick<
  StoredCandidateRestore,
  | 'sessionId'
  | 'operationId'
  | 'previewId'
  | 'candidateSeq'
  | 'workspaceId'
  | 'objectiveRevision'
  | 'folder'
  | 'changes'
  | 'files'
>

const CandidateRowSchema = z.object({
  id: z.number(),
  session_id: z.string(),
  workspace_id: z.string(),
  objective_revision: z.string(),
  seq: z.number(),
  folder: z.string(),
  root_identity: z.string(),
  input: z.string().nullable(),
  held_ref: z.string().nullable(),
  git_common_dir: z.string().nullable(),
  edit_position: z.number(),
  restored_from: z.number().nullable(),
  verification_json: z
    .string()
    .nullable()
    .transform((json) =>
      json === null ? null : PiCandidateVerificationSchema.parse(JSON.parse(json))
    ),
  released_at: z.number().nullable(),
  at: z.number()
})

const RestoreRowSchema = z.object({
  id: z.number(),
  session_id: z.string(),
  operation_id: z.string(),
  preview_id: z.string(),
  candidate_seq: z.number(),
  workspace_id: z.string(),
  objective_revision: z.string(),
  folder: z.string(),
  state: z.enum(['applying', 'applied', 'put-back']),
  changes: z.string().transform((json) => BackedUpChangesSchema.parse(JSON.parse(json))),
  files: z
    .string()
    .transform((json) => z.array(PiCandidateRestoreOutcomeSchema).parse(JSON.parse(json))),
  failure: z
    .string()
    .nullable()
    .transform((json) => (json === null ? null : PutBackFailureSchema.parse(JSON.parse(json)))),
  at: z.number()
})

function storedCandidate(value: unknown): StoredCandidate {
  const row = CandidateRowSchema.parse(value)
  return {
    id: row.id,
    sessionId: row.session_id,
    workspaceId: row.workspace_id,
    objectiveRevision: row.objective_revision,
    seq: row.seq,
    folder: row.folder,
    rootIdentity: row.root_identity,
    input: row.input,
    heldRef: row.held_ref,
    gitCommonDir: row.git_common_dir,
    editPosition: row.edit_position,
    restoredFrom: row.restored_from,
    verification: row.verification_json,
    releasedAt: row.released_at,
    at: row.at
  }
}

function storedRestore(value: unknown): StoredCandidateRestore {
  const row = RestoreRowSchema.parse(value)
  return {
    id: row.id,
    sessionId: row.session_id,
    operationId: row.operation_id,
    previewId: row.preview_id,
    candidateSeq: row.candidate_seq,
    workspaceId: row.workspace_id,
    objectiveRevision: row.objective_revision,
    folder: row.folder,
    state: row.state,
    changes: row.changes,
    files: row.files,
    failure: row.failure,
    at: row.at
  }
}

/** What a client is told about a restore, now or when the same request comes again. */
export function resultOfRestore({
  state,
  files,
  failure
}: StoredCandidateRestore): PiCandidateRestoreResult {
  return state === 'applied'
    ? { ok: true, files }
    : {
        ok: false,
        reason: failure?.reason ?? 'interrupted',
        ...(failure?.path === undefined ? {} : { path: failure.path }),
        ...(failure?.differs.length ? { differs: failure.differs } : {})
      }
}

export class PiCandidateCheckpointRecords {
  private prepared: Database.Database | null = null

  /** Disposable copies of this chat's candidates, on the same database. */
  readonly candidateExports: PiCandidateCheckpointExports

  /** Explicit objectives the owner set for this chat's candidates, on the same database. */
  readonly candidateObjectives: PiCandidateCheckpointObjectives

  constructor(
    private readonly database: () => JournalHostDatabase,
    private readonly now: () => number = Date.now,
    private readonly bounds = BOUNDS
  ) {
    this.candidateExports = new PiCandidateCheckpointExports(database, now)
    this.candidateObjectives = new PiCandidateCheckpointObjectives(database, now)
  }

  private open(): JournalHostDatabase | null {
    const database = this.database()
    if (database.readOnly || database.isClosed) {
      return null
    }
    const { db } = database
    if (this.prepared !== db) {
      db.exec(SCHEMA)
      this.prepared = db
    }
    return database
  }

  canWrite(): boolean {
    return this.open() !== null
  }

  /** Pins a new candidate; seq is the next for its objective revision. Throws when unwritable. */
  addCandidate(candidate: NewCandidate): StoredCandidate {
    const database = this.open()
    if (!database) {
      throw new Error('the chat journal database takes no writes')
    }
    return database.transaction((db) => {
      const row = db
        .prepare(
          `SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM journal_pi_candidates
           WHERE session_id=? AND workspace_id=? AND objective_revision=?`
        )
        .get(candidate.sessionId, candidate.workspaceId, candidate.objectiveRevision)
      const seq = Number(row?.next ?? 1)
      const at = this.now()
      const { lastInsertRowid } = db
        .prepare(
          `INSERT INTO journal_pi_candidates
           (session_id, workspace_id, objective_revision, seq, folder, root_identity, input,
            held_ref, git_common_dir, edit_position, restored_from, verification_json, at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          candidate.sessionId,
          candidate.workspaceId,
          candidate.objectiveRevision,
          seq,
          candidate.folder,
          candidate.rootIdentity,
          candidate.input,
          candidate.heldRef,
          candidate.gitCommonDir,
          candidate.editPosition,
          candidate.restoredFrom,
          candidate.verification ? JSON.stringify(candidate.verification) : null,
          at
        )
      return { ...candidate, id: Number(lastInsertRowid), seq, at, releasedAt: null }
    })
  }

  /** Oldest first. */
  listCandidates(key: CandidateKey): StoredCandidate[] {
    return (
      this.open()
        ?.db.prepare(
          `SELECT * FROM journal_pi_candidates
           WHERE session_id=? AND workspace_id=? AND objective_revision=? ORDER BY seq ASC`
        )
        .all(key.sessionId, key.workspaceId, key.objectiveRevision)
        .map(storedCandidate) ?? []
    )
  }

  getCandidate(key: CandidateKey, seq: number): StoredCandidate | null {
    const row = this.open()
      ?.db.prepare(
        `SELECT * FROM journal_pi_candidates
         WHERE session_id=? AND workspace_id=? AND objective_revision=? AND seq=?`
      )
      .get(key.sessionId, key.workspaceId, key.objectiveRevision, seq)
    return row ? storedCandidate(row) : null
  }

  /** Stores the evidence a candidate was promoted on. Called only for a passed, bound result. */
  setVerification(id: number, verification: PiCandidateVerification): void {
    const json = JSON.stringify(verification)
    this.change(['UPDATE journal_pi_candidates SET verification_json=? WHERE id=?', json, id])
  }

  /**
   * Lets go of pinned files nobody can still want: every candidate outside `keep` is marked
   * released, and rows past the kept limit go. Returns the rows whose refs the caller unholds.
   */
  prune(key: CandidateKey, keep: ReadonlySet<number>): StoredCandidate[] {
    const database = this.open()
    if (!database) {
      return []
    }
    return database.transaction((db) => {
      const rows = db
        .prepare(
          `SELECT * FROM journal_pi_candidates
           WHERE session_id=? AND workspace_id=? AND objective_revision=? ORDER BY seq ASC`
        )
        .all(key.sessionId, key.workspaceId, key.objectiveRevision)
        .map(storedCandidate)
      const now = this.now()
      const released: StoredCandidate[] = []
      const mark = db.prepare(
        'UPDATE journal_pi_candidates SET released_at=? WHERE id=? AND released_at IS NULL'
      )
      const drop = db.prepare('DELETE FROM journal_pi_candidates WHERE id=?')
      rows.forEach((row, index) => {
        if (keep.has(row.seq)) {
          return
        }
        if (row.releasedAt === null) {
          mark.run(now, row.id)
          released.push({ ...row, releasedAt: now })
        }
        if (index < rows.length - CANDIDATE_ROWS_KEPT) {
          drop.run(row.id)
        }
      })
      return released
    })
  }

  /** Trees still held for this chat, across every objective revision. Retention for one
   *  objective must never let go of another objective's pinned trees. */
  heldTrees(sessionId: string): { ref: string; gitCommonDir: string }[] {
    const rows =
      this.open()
        ?.db.prepare(
          `SELECT held_ref, git_common_dir FROM journal_pi_candidates
           WHERE session_id=? AND released_at IS NULL AND held_ref IS NOT NULL`
        )
        .all(sessionId) ?? []
    return rows.map((row) => ({
      ref: String(row.held_ref),
      gitCommonDir: String(row.git_common_dir)
    }))
  }

  /** Stores what is about to be written, with a rescue copy of each file it replaces. Throws when
   *  it can't, and then nothing may be written. */
  beginRestore(restore: NewCandidateRestore, backups: ReadonlyMap<string, Buffer>): number {
    const database = this.open()
    if (!database) {
      throw new Error('the chat journal database takes no writes')
    }
    return database.transaction((db) => {
      const { lastInsertRowid } = db
        .prepare(
          `INSERT INTO journal_pi_candidate_restores
           (session_id, operation_id, preview_id, candidate_seq, workspace_id,
            objective_revision, folder, state, changes, files, at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'applying', ?, ?, ?)`
        )
        .run(
          restore.sessionId,
          restore.operationId,
          restore.previewId,
          restore.candidateSeq,
          restore.workspaceId,
          restore.objectiveRevision,
          restore.folder,
          JSON.stringify(restore.changes),
          JSON.stringify(restore.files),
          this.now()
        )
      const id = Number(lastInsertRowid)
      const keep = db.prepare(
        'INSERT INTO journal_pi_candidate_restore_backups (restore_id, sha256, bytes) VALUES (?, ?, ?)'
      )
      for (const [sha256, bytes] of backups) {
        keep.run(id, sha256, bytes)
      }
      this.makeRoom(db, restore.sessionId, id)
      return id
    })
  }

  /** `owe` stores what the agent must be told, in the same transaction. */
  finishRestore(id: number, owe: () => void): void {
    this.change(["UPDATE journal_pi_candidate_restores SET state='applied' WHERE id=?", id], owe)
  }

  putBackRestore(id: number, failure: PutBackFailure, owe: () => void): void {
    this.change(
      [
        "UPDATE journal_pi_candidate_restores SET state='put-back', failure=? WHERE id=?",
        JSON.stringify(failure),
        id
      ],
      owe
    )
  }

  byOperation(sessionId: string, operationId: string): StoredCandidateRestore | null {
    return this.select('session_id=? AND operation_id=?', [sessionId, operationId])[0] ?? null
  }

  /** The restore that did what this preview showed. One that failed can be tried again from it. */
  doneFromPreview(sessionId: string, previewId: string): StoredCandidateRestore | null {
    const done = "session_id=? AND preview_id=? AND state='applied'"
    return this.select(done, [sessionId, previewId])[0] ?? null
  }

  applying(): StoredCandidateRestore[] {
    return this.select("state='applying'")
  }

  restoresOf(key: CandidateKey): StoredCandidateRestore[] {
    return this.select(
      'session_id=? AND workspace_id=? AND objective_revision=?',
      [key.sessionId, key.workspaceId, key.objectiveRevision],
      'id DESC',
      this.bounds.chatRestores
    ).toReversed()
  }

  /** Restores of this objective revision so far; a reference's epoch is this when it was named. */
  epochOf(key: CandidateKey): number {
    const row = this.open()
      ?.db.prepare(
        `SELECT COUNT(*) AS n FROM journal_pi_candidate_restores
         WHERE session_id=? AND workspace_id=? AND objective_revision=? AND state='applied'`
      )
      .get(key.sessionId, key.workspaceId, key.objectiveRevision)
    return Number(row?.n ?? 0)
  }

  /** Reads back a rescue copy. */
  readBackup(id: number): ReadBackup {
    return async (sha256) => {
      const row = this.open()
        ?.db.prepare(
          'SELECT bytes FROM journal_pi_candidate_restore_backups WHERE restore_id=? AND sha256=?'
        )
        .get(id, sha256)
      const bytes = row?.bytes instanceof Uint8Array ? Buffer.from(row.bytes) : null
      return bytes && sha256OfBackup(bytes) === sha256 ? bytes : null
    }
  }

  /** Drops a purged chat's candidates and restores. Its trees must be let go of first: only these
   *  rows say where they are. Throws when it could not. */
  forget(sessionId: string): void {
    this.open()?.transaction((db) => {
      db.prepare(
        `DELETE FROM journal_pi_candidate_restore_backups WHERE restore_id IN
         (SELECT id FROM journal_pi_candidate_restores WHERE session_id=?)`
      ).run(sessionId)
      db.prepare('DELETE FROM journal_pi_candidate_restores WHERE session_id=?').run(sessionId)
      db.prepare('DELETE FROM journal_pi_candidates WHERE session_id=?').run(sessionId)
    })
    this.candidateExports.forget(sessionId)
    this.candidateObjectives.forget(sessionId)
  }

  private change(
    [sql, ...values]: [sql: string, ...values: (string | number)[]],
    owe?: () => void
  ): void {
    const database = this.open()
    if (!database) {
      throw new Error('the chat journal database takes no writes')
    }
    database.transaction((db) => {
      db.prepare(sql).run(...values)
      owe?.()
    })
  }

  private select(
    where: string,
    values: readonly (string | number)[] = [],
    order: 'id' | 'id DESC' = 'id',
    limit?: number
  ): StoredCandidateRestore[] {
    const sql = `SELECT * FROM journal_pi_candidate_restores WHERE ${where} ORDER BY ${order}${limit === undefined ? '' : ' LIMIT ?'}`
    const rows =
      this.open()
        ?.db.prepare(sql)
        .all(...(limit === undefined ? values : [...values, limit])) ?? []
    return rows.map(storedRestore)
  }

  /** The oldest settled restores go first. One still `applying` keeps its rescue copies. */
  private makeRoom(db: Database.Database, sessionId: string, newest: number): void {
    const settled = db
      .prepare(
        `SELECT id, (SELECT COALESCE(SUM(LENGTH(bytes)), 0)
                     FROM journal_pi_candidate_restore_backups
                     WHERE restore_id=journal_pi_candidate_restores.id) AS size
         FROM journal_pi_candidate_restores
         WHERE session_id=? AND id<>? AND state<>'applying' ORDER BY id DESC`
      )
      .all(sessionId, newest)
    let bytes = 0
    for (const [index, { id, size }] of settled.entries()) {
      bytes += Number(size)
      if (bytes > this.bounds.chatBytes || index >= this.bounds.chatRestores) {
        db.prepare('DELETE FROM journal_pi_candidate_restore_backups WHERE restore_id=?').run(
          Number(id)
        )
      }
      if (index >= this.bounds.chatRestores) {
        db.prepare('DELETE FROM journal_pi_candidate_restores WHERE id=?').run(Number(id))
      }
    }
  }
}
