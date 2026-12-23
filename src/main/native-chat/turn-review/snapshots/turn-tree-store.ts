import type Database from '../../../sqlite/sync-database'
import type { JournalHostDatabase } from '../../agent-session-journal/journal-host-database'

/** `expiring` and `deleting` still have a ref to remove; `expired` is remembered so an older card
 *  can say its changes are no longer available. */
export type TurnTreeState = 'kept' | 'expiring' | 'expired' | 'deleting'

export type TurnTreeRow = {
  sessionId: string
  turnId: string
  cwd: string
  prefix: string
  gitCommonDir: string
  fromTree: string
  toTree: string
  state: TurnTreeState
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_turn_trees (
  session_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  cwd TEXT NOT NULL,
  prefix TEXT NOT NULL,
  git_common_dir TEXT NOT NULL,
  from_tree TEXT NOT NULL,
  to_tree TEXT NOT NULL,
  state TEXT NOT NULL,
  PRIMARY KEY (session_id, turn_id)
);
CREATE TABLE IF NOT EXISTS journal_turn_tree_purges (
  session_id TEXT PRIMARY KEY
);
`

function decodeState(value: string): TurnTreeState {
  return value === 'kept' || value === 'expiring' || value === 'deleting' ? value : 'expired'
}

function decodeRow(raw: Record<string, unknown>): TurnTreeRow {
  return {
    sessionId: String(raw.session_id),
    turnId: String(raw.turn_id),
    cwd: String(raw.cwd),
    prefix: String(raw.prefix),
    gitCommonDir: String(raw.git_common_dir),
    fromTree: String(raw.from_tree),
    toTree: String(raw.to_tree),
    state: decodeState(String(raw.state))
  }
}

/** What the host remembers of retained turns, on its chat journal connection, so a deletion that
 *  could not run survives a restart. */
export class TurnTreeStore {
  private prepared: Database.Database | null = null

  constructor(private readonly database: () => JournalHostDatabase) {}

  private db(): Database.Database {
    const db = this.database().db
    if (this.prepared !== db && !this.database().readOnly) {
      db.exec(SCHEMA)
      this.prepared = db
    }
    return db
  }

  get writable(): boolean {
    return !this.database().readOnly && !this.database().isClosed
  }

  /** Re-inserted, so the row's order is when it was last retained. */
  put(row: TurnTreeRow): void {
    const db = this.db()
    db.prepare('DELETE FROM journal_turn_trees WHERE session_id=? AND turn_id=?').run(
      row.sessionId,
      row.turnId
    )
    db.prepare(
      `INSERT INTO journal_turn_trees
        (session_id, turn_id, cwd, prefix, git_common_dir, from_tree, to_tree, state)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      row.sessionId,
      row.turnId,
      row.cwd,
      row.prefix,
      row.gitCommonDir,
      row.fromTree,
      row.toTree,
      row.state
    )
  }

  get(sessionId: string, turnId: string): TurnTreeRow | null {
    const raw = this.db()
      .prepare('SELECT * FROM journal_turn_trees WHERE session_id=? AND turn_id=?')
      .get(sessionId, turnId)
    return raw ? decodeRow(raw) : null
  }

  /** Oldest first. */
  list(sessionId: string): TurnTreeRow[] {
    return this.db()
      .prepare('SELECT * FROM journal_turn_trees WHERE session_id=? ORDER BY rowid')
      .all(sessionId)
      .map(decodeRow)
  }

  /** Turns that aged out, whether or not their refs are gone yet. Oldest first. */
  expiredTurns(sessionId: string): string[] {
    return this.db()
      .prepare(
        `SELECT turn_id FROM journal_turn_trees
          WHERE session_id=? AND state IN ('expiring','expired') ORDER BY rowid`
      )
      .all(sessionId)
      .map((raw) => String(raw.turn_id))
  }

  sessionsOwingDeletion(): string[] {
    return this.db()
      .prepare(
        `SELECT DISTINCT session_id FROM journal_turn_trees WHERE state IN ('expiring','deleting')`
      )
      .all()
      .map((raw) => String(raw.session_id))
  }

  notePurge(sessionId: string): void {
    this.db()
      .prepare('INSERT OR IGNORE INTO journal_turn_tree_purges (session_id) VALUES (?)')
      .run(sessionId)
  }

  /** Chats whose purge was begun and not yet settled. */
  purgesNoted(): string[] {
    return this.db()
      .prepare('SELECT session_id FROM journal_turn_tree_purges')
      .all()
      .map((raw) => String(raw.session_id))
  }

  forgetPurge(sessionId: string): void {
    this.db().prepare('DELETE FROM journal_turn_tree_purges WHERE session_id=?').run(sessionId)
  }

  setState(sessionId: string, turnId: string, state: TurnTreeState): void {
    this.db()
      .prepare('UPDATE journal_turn_trees SET state=? WHERE session_id=? AND turn_id=?')
      .run(state, sessionId, turnId)
  }

  markDeleting(sessionId: string): void {
    this.db()
      .prepare(`UPDATE journal_turn_trees SET state='deleting' WHERE session_id=?`)
      .run(sessionId)
  }

  remove(sessionId: string, turnId: string): void {
    this.db()
      .prepare('DELETE FROM journal_turn_trees WHERE session_id=? AND turn_id=?')
      .run(sessionId, turnId)
  }
}
