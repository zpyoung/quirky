// What Pi's edit tools made of each file, on the chat journal database: exact contents before and
// after every call that explains its change, and why there are none for the others.

import { createHash } from 'node:crypto'
import type { EditTool } from '../../../shared/harness-bridge/edit-versions-contract'
import type Database from '../../sqlite/sync-database'
import type { JournalHostDatabase } from '../../native-chat/agent-session-journal/journal-host-database'
import { RETAINED_TURNS_PER_CHAT } from '../../native-chat/turn-review/snapshots/turn-tree-retention'
import { sameContents, type EditStep, type FileContents } from './edit-explanation'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_edit_versions (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  workspace TEXT NOT NULL,
  root TEXT NOT NULL,
  path TEXT NOT NULL,
  tool TEXT NOT NULL,
  state TEXT NOT NULL,
  reason TEXT,
  before_digest TEXT,
  after_digest TEXT,
  saved_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS journal_edit_versions_turn ON journal_edit_versions (session_id, turn_id);
CREATE TABLE IF NOT EXISTS journal_edit_contents (
  session_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  size INTEGER NOT NULL,
  bytes BLOB NOT NULL,
  PRIMARY KEY (session_id, digest)
);
CREATE INDEX IF NOT EXISTS journal_edit_contents_size ON journal_edit_contents (session_id, size);
`

export const EDIT_VERSION_BOUNDS = {
  chatTurns: RETAINED_TURNS_PER_CHAT,
  chatBytes: 32 * 1024 * 1024,
  hostBytes: 256 * 1024 * 1024,
  /** Rows without contents still say that a turn's versions are gone. */
  chatRows: 5_000
}

export const EDIT_VERSION_REASONS = [
  'outside-workspace',
  'too-large',
  'not-text',
  'withheld',
  'unreadable',
  'no-version',
  'unexplained',
  'other-writer',
  'unwatched',
  'unclear-request',
  'not-stored'
] as const
export type EditVersionReason = (typeof EDIT_VERSION_REASONS)[number]

export type EditedWorkspace = {
  id: string
  /** The folder itself, so another one at the same place isn't taken for it. */
  root: string
}
export type StartedEdit = {
  callId: string
  turnId: string
  tool: EditTool
  workspace: EditedWorkspace
  path: string
}
/** A stored call. Its own id can't name it: providers may use one again. */
export type EditRow = number
export type SavedEdit = {
  callId: string
  tool: EditTool
  /** Null when the call made the file. */
  before: FileContents
  after: Buffer
}
/** What Pi's edit tools did to one file in one turn. */
export type FileEdits = { path: string; workspace: EditedWorkspace } & (
  | {
      state: 'proven'
      edits: SavedEdit[]
      /** Something else changed the file between two of them, so only a merge can undo them. */
      othersBetween: boolean
    }
  | { state: 'review-only'; reason: EditVersionReason }
  | { state: 'expired' }
)

type Row = Record<string, unknown>

const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const toolOf = ({ tool }: Row): EditTool => (tool === 'write' ? 'write' : 'edit')

export class EditVersions {
  private prepared: Database.Database | null = null

  constructor(
    private readonly database: () => JournalHostDatabase,
    private readonly now: () => number = Date.now,
    private readonly bounds = EDIT_VERSION_BOUNDS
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
    }
    return database
  }

  /** Written before the call runs: if Quirky never learns how it ended, a version is missing.
   *  Null when it can't be stored. */
  started(session: string, { callId, turnId, tool, workspace, path }: StartedEdit): EditRow | null {
    const db = this.open()?.db
    if (!db) {
      return null
    }
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO journal_edit_versions
         (session_id, call_id, turn_id, position, workspace, root, path, tool, state, reason, saved_at)
         SELECT ?, ?, ?, COALESCE(MAX(position), 0) + 1, ?, ?, ?, ?, 'review-only', 'no-version', ?
         FROM journal_edit_versions WHERE session_id=?`
      )
      .run(session, callId, turnId, workspace.id, workspace.root, path, tool, this.now(), session)
    this.makeRoom(db, session)
    return Number(lastInsertRowid)
  }

  /** The calls that changed a file, in the order that explains it. False when a call's row is gone, as
   *  after its chat was deleted: contents no row names would never be dropped. */
  proven(
    session: string,
    steps: readonly (Omit<EditStep, 'id'> & { row: EditRow | null })[]
  ): boolean {
    const saved = this.open()?.transaction((db) => {
      const known = db.prepare('SELECT 1 FROM journal_edit_versions WHERE session_id=? AND id=?')
      if (!steps.every(({ row }) => row !== null && known.get(session, row))) {
        return false
      }
      const place = db.prepare(
        `UPDATE journal_edit_versions SET state='proven', reason=NULL, before_digest=?, after_digest=?,
           position=(SELECT MAX(position) + 1 FROM journal_edit_versions WHERE session_id=?)
         WHERE session_id=? AND id=?`
      )
      for (const { row, before, after } of steps) {
        const from = before && this.keep(db, session, before)
        place.run(from, this.keep(db, session, after), session, session, row)
      }
      this.makeRoom(db, session)
      return true
      // An OS crash may lose these: a missing version only means there is nothing to undo.
    }, true)
    return saved ?? false
  }

  reviewOnly(session: string, rows: readonly (EditRow | null)[], reason: EditVersionReason): void {
    const place = this.open()?.db.prepare(
      'UPDATE journal_edit_versions SET reason=? WHERE session_id=? AND id=?'
    )
    for (const row of rows) {
      place?.run(reason, session, row)
    }
  }

  /** Forgets calls that changed nothing. */
  unchanged(session: string, rows: readonly (EditRow | null)[]): void {
    const place = this.open()?.db.prepare(
      'DELETE FROM journal_edit_versions WHERE session_id=? AND id=?'
    )
    for (const row of rows) {
      place?.run(session, row)
    }
  }

  /** The files Pi's edit tools changed in a turn, or only the one at `path`. One it isn't in has
   *  nothing Quirky can vouch for. */
  ofTurn(session: string, turnId: string, path: string | null = null): FileEdits[] {
    const db = this.open()?.db
    const rows =
      db
        ?.prepare(
          `SELECT call_id, workspace, root, path, tool, state, reason, before_digest, after_digest
           FROM journal_edit_versions
           WHERE session_id=? AND turn_id=? AND (? IS NULL OR path=?) ORDER BY position`
        )
        .all(session, turnId, path, path) ?? []
    const files = Map.groupBy(rows, (row) =>
      JSON.stringify([row.workspace, row.root, String(row.path)])
    )
    return [...files.values()].flatMap((calls) => {
      const [first] = calls
      return db && first ? [this.fileEdits(db, session, first, calls)] : []
    })
  }

  private fileEdits(
    db: Database.Database,
    session: string,
    first: Row,
    calls: readonly Row[]
  ): FileEdits {
    const file = {
      path: String(first.path),
      workspace: { id: String(first.workspace), root: String(first.root) }
    }
    const unproven = calls.find(({ state }) => state === 'review-only')
    if (unproven) {
      const reason = EDIT_VERSION_REASONS.find((known) => known === unproven.reason)
      return { ...file, state: 'review-only', reason: reason ?? 'no-version' }
    }
    if (calls.some(({ state }) => state === 'expired')) {
      return { ...file, state: 'expired' }
    }
    const edits: SavedEdit[] = []
    for (const row of calls) {
      const before =
        row.before_digest === null ? null : this.contents(db, session, row.before_digest)
      const after = this.contents(db, session, row.after_digest)
      if (before === undefined || after === undefined) {
        return { ...file, state: 'review-only', reason: 'no-version' }
      }
      edits.push({ callId: String(row.call_id), tool: toolOf(row), before, after })
    }
    const othersBetween = edits.some(
      ({ before }, index) => index > 0 && !sameContents(before, edits[index - 1]?.after ?? null)
    )
    return { ...file, state: 'proven', edits, othersBetween }
  }

  /** Undefined unless exactly what was saved is still there. */
  private contents(db: Database.Database, session: string, name: unknown): Buffer | undefined {
    const row = db
      .prepare('SELECT bytes FROM journal_edit_contents WHERE session_id=? AND digest=?')
      .get(session, String(name))
    const bytes = row?.bytes instanceof Uint8Array ? Buffer.from(row.bytes) : undefined
    return bytes && digest(bytes) === name ? bytes : undefined
  }

  /** The newest position any call holds; a candidate pinned now stores it, so edits proven after
   *  it are the ones that came later. 0 when nothing was ever recorded. */
  latestPosition(session: string): number {
    const row = this.open()
      ?.db.prepare('SELECT MAX(position) AS last FROM journal_edit_versions WHERE session_id=?')
      .get(session)
    return Number(row?.last ?? 0)
  }

  /** Tells whether a file went from `then` to `now` only through Pi's edit tools, in calls after
   *  `afterPosition`. Anyone else's change breaks the chain, as an unproven or expired call does. */
  provenChangesSince(
    session: string,
    workspace: EditedWorkspace,
    afterPosition: number
  ): (path: string, then: FileContents, now: FileContents) => boolean {
    const rows =
      this.open()
        ?.db.prepare(
          `SELECT path, before_digest, after_digest FROM journal_edit_versions
           WHERE session_id=? AND workspace=? AND root=? AND state='proven' AND position>?
           ORDER BY position`
        )
        .all(session, workspace.id, workspace.root, afterPosition) ?? []
    const edits = Map.groupBy(rows, (row) => String(row.path))
    return (path, then, now) => {
      const reached = new Set<unknown>([then && digest(then)])
      for (const { before_digest: before, after_digest: after } of edits.get(path) ?? []) {
        if (reached.has(before)) {
          reached.add(after)
        }
      }
      return edits.has(path) && reached.has(now && digest(now))
    }
  }

  forget(session: string): void {
    this.open()?.transaction((db) => {
      db.prepare('DELETE FROM journal_edit_versions WHERE session_id=?').run(session)
      db.prepare('DELETE FROM journal_edit_contents WHERE session_id=?').run(session)
    })
  }

  private keep(db: Database.Database, session: string, bytes: Buffer): string {
    const name = digest(bytes)
    db.prepare(
      'INSERT OR IGNORE INTO journal_edit_contents (session_id, digest, size, bytes) VALUES (?, ?, ?, ?)'
    ).run(session, name, bytes.length, bytes)
    return name
  }

  /** Whole turns go, oldest first, so a turn never keeps only some of its versions. */
  private makeRoom(db: Database.Database, session: string): void {
    const { chatTurns, chatBytes, hostBytes, chatRows } = this.bounds
    const turns = db
      .prepare(
        `SELECT turn_id, COUNT(*) AS calls, SUM(state='proven') AS proven
         FROM journal_edit_versions WHERE session_id=? GROUP BY turn_id ORDER BY MAX(position) DESC`
      )
      .all(session)
    let calls = 0
    for (const [index, turn] of turns.entries()) {
      calls += Number(turn.calls)
      if (index > 0 && calls > chatRows) {
        db.prepare('DELETE FROM journal_edit_versions WHERE session_id=? AND turn_id=?').run(
          session,
          turn.turn_id
        )
        this.dropUnused(db, session)
      } else if (index >= chatTurns && Number(turn.proven) > 0) {
        this.expire(db, session, String(turn.turn_id))
      }
    }
    this.expireUntil(db, chatBytes, session)
    this.expireUntil(db, hostBytes, null)
  }

  private expireUntil(db: Database.Database, limit: number, session: string | null): void {
    const held = db.prepare(
      'SELECT SUM(size) AS bytes FROM journal_edit_contents WHERE ? IS NULL OR session_id=?'
    )
    const oldest = db.prepare(
      `SELECT session_id, turn_id FROM journal_edit_versions
       WHERE state='proven' AND (? IS NULL OR session_id=?)
       GROUP BY session_id, turn_id ORDER BY MAX(saved_at), MAX(position) LIMIT 1`
    )
    while (Number(held.get(session, session)?.bytes ?? 0) > limit) {
      const turn = oldest.get(session, session)
      if (!turn) {
        return
      }
      this.expire(db, String(turn.session_id), String(turn.turn_id))
    }
  }

  private expire(db: Database.Database, session: string, turnId: string): void {
    db.prepare(
      `UPDATE journal_edit_versions SET state='expired'
       WHERE session_id=? AND turn_id=? AND state='proven'`
    ).run(session, turnId)
    this.dropUnused(db, session)
  }

  private dropUnused(db: Database.Database, session: string): void {
    db.prepare(
      `DELETE FROM journal_edit_contents WHERE session_id=? AND digest NOT IN (
         SELECT before_digest FROM journal_edit_versions
         WHERE session_id=? AND state='proven' AND before_digest IS NOT NULL
         UNION SELECT after_digest FROM journal_edit_versions
         WHERE session_id=? AND state='proven')`
    ).run(session, session, session)
  }
}
