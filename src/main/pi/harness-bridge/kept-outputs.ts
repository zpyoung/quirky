// The originals of tool output that a chat's requests leave out, on the chat journal database. Each
// belongs to one chat in one workspace, and its text goes once it is old or there is too much.

import { createHash } from 'node:crypto'
import {
  SHORTER_OUTPUT_LIMITS,
  type KeptOutput,
  type RecallAnswer,
  type RecallRequest
} from '../../../shared/harness-bridge/shorter-output-contract'
import type Database from '../../sqlite/sync-database'
import type { JournalHostDatabase } from '../../native-chat/agent-session-journal/journal-host-database'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_kept_outputs (
  session_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  workspace TEXT NOT NULL,
  tool TEXT NOT NULL,
  path TEXT,
  revision TEXT NOT NULL,
  superseded_by TEXT,
  size INTEGER NOT NULL,
  lines INTEGER NOT NULL,
  kept_at INTEGER NOT NULL,
  text TEXT,
  PRIMARY KEY (session_id, operation)
);
CREATE INDEX IF NOT EXISTS journal_kept_outputs_age ON journal_kept_outputs (kept_at);
`

export const KEPT_OUTPUT_BOUNDS = {
  ageMs: 7 * 24 * 60 * 60 * 1000,
  chatCharacters: 4 * 1024 * 1024,
  hostCharacters: 64 * 1024 * 1024,
  /** Rows a chat keeps, so one whose text is gone is still called expired. */
  chatRows: 500
}

const DROP = 'UPDATE journal_kept_outputs SET text=NULL WHERE text IS NOT NULL AND'
const LINES_UNLESS_ASKED = 200
/** Leaves room in one message of the bridge for the rest of the answer. */
const ANSWER_BYTES = 48 * 1024

type Scope = { session: string; workspace: string }
type Row = Record<string, unknown>

const digest = (text: string): string => createHash('sha256').update(text).digest('hex')

function described(row: Row): Pick<KeptOutput, 'operation' | 'tool' | 'path' | 'revision'> {
  return {
    operation: String(row.operation),
    tool: row.tool === 'read' ? 'read' : 'bash',
    path: row.path === null ? null : String(row.path),
    revision: String(row.revision)
  }
}

/** The lines asked for, as many as fit in one answer. None when the text ends before them. */
function excerpt(
  text: string,
  from: number,
  last: number | undefined
): Pick<Extract<RecallAnswer, { state: 'kept' }>, 'from' | 'to' | 'text'> {
  const wanted = text.split('\n').slice(from - 1, last ?? from - 1 + LINES_UNLESS_ASKED)
  let characters = 0
  let bytes = 0
  const fitting = wanted.findIndex((line) => {
    characters += line.length + 1
    bytes += Buffer.byteLength(JSON.stringify(line))
    return characters > SHORTER_OUTPUT_LIMITS.recalled || bytes > ANSWER_BYTES
  })
  const lines = fitting === -1 ? wanted : wanted.slice(0, fitting)
  return { from, to: from - 1 + lines.length, text: lines.join('\n') }
}

export class KeptOutputs {
  private prepared: Database.Database | null = null

  constructor(
    private readonly database: () => JournalHostDatabase,
    private readonly now: () => number = Date.now,
    private readonly bounds = KEPT_OUTPUT_BOUNDS
  ) {}

  /** Null while the database can't take a write. */
  private open(): JournalHostDatabase | null {
    const database = this.database()
    if (database.readOnly || database.isClosed) {
      return null
    }
    const { db } = database
    if (this.prepared !== db) {
      db.exec(SCHEMA)
      this.prepared = db
      this.dropOld(db)
    }
    return database
  }

  /** False when the original isn't here afterwards, so it must be sent whole. */
  keep({ session, workspace }: Scope, output: KeptOutput): boolean {
    const { operation, tool, path, revision, supersededBy, text } = output
    const lines = text.split('\n')
    if (
      text.length > SHORTER_OUTPUT_LIMITS.output ||
      lines.some((line) => line.length > SHORTER_OUTPUT_LIMITS.line) ||
      digest(text) !== revision
    ) {
      return false
    }
    const kept = this.open()?.transaction((db) => {
      db.prepare(
        `INSERT OR REPLACE INTO journal_kept_outputs
         (session_id, operation, workspace, tool, path, revision, superseded_by, size, lines, kept_at, text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        session,
        operation,
        workspace,
        tool,
        path,
        revision,
        supersededBy,
        text.length,
        lines.length,
        this.now(),
        text
      )
      this.expire(db, session)
      return true
      // An OS crash may lose these: Pi's own transcript still has every original.
    }, true)
    return kept ?? false
  }

  /** Reads back only what this chat kept in this workspace, and only what was asked for. */
  recall(scope: Scope, request: RecallRequest): RecallAnswer {
    const db = this.open()?.db
    const rows = db ? this.rows(db, scope, request) : []
    if (!request.operation && !request.path) {
      return {
        state: 'list',
        outputs: rows.slice(0, SHORTER_OUTPUT_LIMITS.listed).map((row) => ({
          ...described(row),
          lines: Number(row.lines),
          expired: this.isExpired(row),
          superseded: row.superseded_by !== null
        }))
      }
    }
    const [row] = rows
    if (!row) {
      return { state: 'unknown' }
    }
    if (this.isExpired(row)) {
      return { ...described(row), state: 'expired' }
    }
    const text = db ? this.text(db, scope.session, String(row.operation)) : ''
    if (digest(text) !== row.revision) {
      throw new Error('a kept output no longer matches its revision')
    }
    return {
      ...described(row),
      state: 'kept',
      supersededBy: row.superseded_by === null ? null : String(row.superseded_by),
      lines: Number(row.lines),
      ...excerpt(text, request.from ?? 1, request.to)
    }
  }

  /** Drops the text of what is too old, in every chat. */
  dropExpired(): void {
    const db = this.open()?.db
    if (db) {
      this.dropOld(db)
    }
  }

  forget(session: string): void {
    this.open()?.db.prepare('DELETE FROM journal_kept_outputs WHERE session_id=?').run(session)
  }

  /** Newest first. */
  private rows(
    db: Database.Database,
    { session, workspace }: Scope,
    { operation, path, revision }: RecallRequest
  ): Row[] {
    return db
      .prepare(
        `SELECT operation, tool, path, revision, superseded_by, lines, kept_at, text IS NULL AS gone
         FROM journal_kept_outputs
         WHERE session_id=? AND workspace=?
           AND (? IS NULL OR operation=?) AND (? IS NULL OR path=?) AND revision LIKE ?
         ORDER BY rowid DESC`
      )
      .all(
        session,
        workspace,
        operation ?? null,
        operation ?? null,
        path ?? null,
        path ?? null,
        `${revision ?? ''}%`
      )
  }

  private text(db: Database.Database, session: string, operation: string): string {
    const row = db
      .prepare('SELECT text FROM journal_kept_outputs WHERE session_id=? AND operation=?')
      .get(session, operation)
    return String(row?.text)
  }

  private isExpired({ gone, kept_at: keptAt }: Row): boolean {
    return gone === 1 || Number(keptAt) <= this.now() - this.bounds.ageMs
  }

  private dropOld(db: Database.Database): void {
    db.prepare(`${DROP} kept_at<=?`).run(this.now() - this.bounds.ageMs)
  }

  /** Drops the text of what is too old or too much, oldest first, here and on the whole host. */
  private expire(db: Database.Database, session: string): void {
    const { chatCharacters, hostCharacters, chatRows } = this.bounds
    this.dropOld(db)
    const held = `SELECT rowid AS id, SUM(size) OVER (ORDER BY rowid DESC) AS held
                  FROM journal_kept_outputs WHERE text IS NOT NULL`
    db.prepare(`${DROP} rowid IN (SELECT id FROM (${held} AND session_id=?) WHERE held>?)`).run(
      session,
      chatCharacters
    )
    db.prepare(`${DROP} rowid IN (SELECT id FROM (${held}) WHERE held>?)`).run(hostCharacters)
    db.prepare(
      `DELETE FROM journal_kept_outputs WHERE session_id=? AND rowid NOT IN (
         SELECT rowid FROM journal_kept_outputs WHERE session_id=? ORDER BY rowid DESC LIMIT ?)`
    ).run(session, session, chatRows)
  }
}
