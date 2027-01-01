// Each undo of Pi's edits, on the chat journal database: what it was about to change, a copy of every
// file it replaced, and how it ended. The row and the copies are stored before the first file is
// touched, so an exit in the middle can be put back and a repeated request answered.

import { z } from 'zod'
import {
  TurnUndoOutcomesSchema,
  type TurnUndoOutcome,
  type TurnUndoResult
} from '../../../../shared/turn-undo'
import type Database from '../../../sqlite/sync-database'
import type { JournalHostDatabase } from '../../agent-session-journal/journal-host-database'
import { sha256OfBackup, type BackedUpChange, type ReadBackup } from '../revert/backed-up-changes'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_turn_undos (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  preview_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  folder TEXT NOT NULL,
  state TEXT NOT NULL,
  told INTEGER NOT NULL DEFAULT 0,
  changes TEXT NOT NULL,
  files TEXT NOT NULL,
  failure TEXT,
  UNIQUE (session_id, operation_id)
);
CREATE TABLE IF NOT EXISTS journal_turn_undo_backups (
  undo_id INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  bytes BLOB NOT NULL,
  PRIMARY KEY (undo_id, sha256)
);
`

const TURN_UNDO_BOUNDS = {
  /** Undos a chat keeps an answer for. */
  chatUndos: 200,
  /** Copies of replaced files a chat keeps besides those of its newest undo. */
  chatBytes: 64 * 1024 * 1024
}

const SideSchema = z.object({ sha256: z.string(), mode: z.number() }).nullable()
export const BackedUpChangesSchema: z.ZodType<BackedUpChange[]> = z.array(
  z.object({ path: z.string(), before: SideSchema, after: SideSchema })
)
/** How changes that were put back failed, and the files that still differ. */
export const PutBackFailureSchema = z.object({
  reason: z.enum(['write-failed', 'interrupted']),
  path: z.string().optional(),
  differs: z.array(z.string())
})
export type PutBackFailure = z.infer<typeof PutBackFailureSchema>

const RowSchema = z.object({
  id: z.number(),
  session_id: z.string(),
  operation_id: z.string(),
  turn_id: z.string(),
  folder: z.string(),
  state: z.enum(['applying', 'undone', 'put-back']),
  told: z.number(),
  changes: z.string().transform((json) => BackedUpChangesSchema.parse(JSON.parse(json))),
  files: z.string().transform((json) => TurnUndoOutcomesSchema.parse(JSON.parse(json))),
  failure: z
    .string()
    .nullable()
    .transform((json) => (json === null ? null : PutBackFailureSchema.parse(JSON.parse(json))))
})

export type StoredTurnUndo = {
  id: number
  sessionId: string
  operationId: string
  turnId: string
  folder: string
  /** `applying`: it started and nothing says how it ended. */
  state: 'applying' | 'undone' | 'put-back'
  /** Whether the chat shows it. */
  told: boolean
  changes: BackedUpChange[]
  files: TurnUndoOutcome[]
  failure: PutBackFailure | null
}

type NewTurnUndo = Pick<
  StoredTurnUndo,
  'sessionId' | 'operationId' | 'turnId' | 'folder' | 'changes' | 'files'
> & { previewId: string }

function storedUndo(value: unknown): StoredTurnUndo {
  const row = RowSchema.parse(value)
  return {
    id: row.id,
    sessionId: row.session_id,
    operationId: row.operation_id,
    turnId: row.turn_id,
    folder: row.folder,
    state: row.state,
    told: row.told === 1,
    changes: row.changes,
    files: row.files,
    failure: row.failure
  }
}

/** What the person who asked is told, now or when the same request comes again. */
export function resultOfUndo({ state, files, failure }: StoredTurnUndo): TurnUndoResult {
  return state === 'undone'
    ? { ok: true, files }
    : {
        ok: false,
        reason: failure?.reason ?? 'interrupted',
        ...(failure?.path === undefined ? {} : { path: failure.path }),
        ...(failure?.differs.length ? { differs: failure.differs } : {})
      }
}

export class TurnUndoRecords {
  private prepared: Database.Database | null = null

  constructor(
    private readonly database: () => JournalHostDatabase,
    private readonly bounds = TURN_UNDO_BOUNDS
  ) {}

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

  /** Stores what is about to be written, with a copy of each file as it was. Throws when it can't,
   *  and then nothing may be written. */
  begin(undo: NewTurnUndo, backups: ReadonlyMap<string, Buffer>): number {
    const database = this.open()
    if (!database) {
      throw new Error('the chat journal database takes no writes')
    }
    return database.transaction((db) => {
      const { lastInsertRowid } = db
        .prepare(
          `INSERT INTO journal_turn_undos
           (session_id, operation_id, preview_id, turn_id, folder, state, changes, files)
           VALUES (?, ?, ?, ?, ?, 'applying', ?, ?)`
        )
        .run(
          undo.sessionId,
          undo.operationId,
          undo.previewId,
          undo.turnId,
          undo.folder,
          JSON.stringify(undo.changes),
          JSON.stringify(undo.files)
        )
      const id = Number(lastInsertRowid)
      const keep = db.prepare(
        'INSERT INTO journal_turn_undo_backups (undo_id, sha256, bytes) VALUES (?, ?, ?)'
      )
      for (const [sha256, bytes] of backups) {
        keep.run(id, sha256, bytes)
      }
      this.makeRoom(db, undo.sessionId, id)
      return id
    })
  }

  /** `owe` stores what the agent must be told, in the same transaction. */
  finish(id: number, owe: () => void): void {
    this.change(["UPDATE journal_turn_undos SET state='undone' WHERE id=?", id], owe)
  }

  putBack(id: number, failure: PutBackFailure, owe: () => void): void {
    this.change(
      [
        "UPDATE journal_turn_undos SET state='put-back', failure=? WHERE id=?",
        JSON.stringify(failure),
        id
      ],
      owe
    )
  }

  markTold(id: number): void {
    this.change(['UPDATE journal_turn_undos SET told=1 WHERE id=?', id])
  }

  byOperation(sessionId: string, operationId: string): StoredTurnUndo | null {
    return this.select('session_id=? AND operation_id=?', sessionId, operationId)[0] ?? null
  }

  /** The undo that did what this preview showed. One that failed can be tried again from it. */
  doneFromPreview(sessionId: string, previewId: string): StoredTurnUndo | null {
    const [done] = this.select(
      "session_id=? AND preview_id=? AND state='undone'",
      sessionId,
      previewId
    )
    return done ?? null
  }

  /** The files of a turn that undos took Pi's edits out of. */
  undonePaths(sessionId: string, turnId: string): Set<string> {
    const undos = this.select("session_id=? AND turn_id=? AND state='undone'", sessionId, turnId)
    return new Set(
      undos.flatMap(({ files }) =>
        files.flatMap(({ path, state }) => (state === 'undone' ? [path] : []))
      )
    )
  }

  applying(): StoredTurnUndo[] {
    return this.select("state='applying'")
  }

  untold(sessionId: string): StoredTurnUndo[] {
    return this.select("session_id=? AND told=0 AND state<>'applying'", sessionId)
  }

  /** Reads back what a file held before this undo. */
  readBackup(id: number): ReadBackup {
    return async (sha256) => {
      const row = this.open()
        ?.db.prepare('SELECT bytes FROM journal_turn_undo_backups WHERE undo_id=? AND sha256=?')
        .get(id, sha256)
      const bytes = row?.bytes instanceof Uint8Array ? Buffer.from(row.bytes) : null
      return bytes && sha256OfBackup(bytes) === sha256 ? bytes : null
    }
  }

  /** Drops a purged chat's undos. Throws when it could not, so the caller can try again. */
  forget(sessionId: string): void {
    this.open()?.transaction((db) => {
      db.prepare(
        `DELETE FROM journal_turn_undo_backups WHERE undo_id IN
         (SELECT id FROM journal_turn_undos WHERE session_id=?)`
      ).run(sessionId)
      db.prepare('DELETE FROM journal_turn_undos WHERE session_id=?').run(sessionId)
    })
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

  private select(where: string, ...values: (string | number)[]): StoredTurnUndo[] {
    const rows =
      this.open()
        ?.db.prepare(`SELECT * FROM journal_turn_undos WHERE ${where} ORDER BY id`)
        .all(...values) ?? []
    return rows.map(storedUndo)
  }

  /** The oldest settled undos go first. One still `applying` keeps its copies: they put it back. */
  private makeRoom(db: Database.Database, sessionId: string, newest: number): void {
    const settled = db
      .prepare(
        `SELECT id, (SELECT COALESCE(SUM(LENGTH(bytes)), 0) FROM journal_turn_undo_backups
                     WHERE undo_id=journal_turn_undos.id) AS size
         FROM journal_turn_undos
         WHERE session_id=? AND id<>? AND state<>'applying' ORDER BY id DESC`
      )
      .all(sessionId, newest)
    let bytes = 0
    for (const [index, { id, size }] of settled.entries()) {
      bytes += Number(size)
      if (bytes > this.bounds.chatBytes || index >= this.bounds.chatUndos) {
        db.prepare('DELETE FROM journal_turn_undo_backups WHERE undo_id=?').run(Number(id))
      }
      if (index >= this.bounds.chatUndos) {
        db.prepare('DELETE FROM journal_turn_undos WHERE id=?').run(Number(id))
      }
    }
  }
}
