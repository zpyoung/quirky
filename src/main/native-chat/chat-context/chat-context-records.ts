// Pins and goals on the chat journal database. A goal stays as a superseded row when another takes
// its place, so nothing can bring it back unnoticed.

import type Database from '../../sqlite/sync-database'
import {
  CHAT_CONTEXT_SCOPES,
  CHAT_CONTEXT_SECTIONS,
  type ChatContextScope,
  type ChatContextSection,
  type ChatContextSource
} from '../../../shared/chat-context/chat-context'
import type { JournalHostDatabase } from '../agent-session-journal/journal-host-database'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_context_pins (
  scope TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  pin_id TEXT NOT NULL,
  section TEXT NOT NULL,
  text TEXT NOT NULL,
  author TEXT NOT NULL,
  source TEXT,
  required INTEGER NOT NULL,
  suggested INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  PRIMARY KEY (scope, scope_key, pin_id)
);
CREATE TABLE IF NOT EXISTS journal_context_goals (
  session_id TEXT NOT NULL,
  goal_id TEXT NOT NULL,
  text TEXT NOT NULL,
  revision INTEGER NOT NULL,
  superseded INTEGER NOT NULL,
  PRIMARY KEY (session_id, goal_id)
);
`

export type ChatContextPin = {
  scope: ChatContextScope
  scopeKey: string
  id: string
  section: ChatContextSection
  text: string
  author: 'user' | 'agent'
  source?: ChatContextSource
  required: boolean
  /** An agent asked for it and no person has agreed: it is shown, never sent. */
  suggested: boolean
  revision: number
}
export type ChatContextGoal = { id: string; text: string; revision: number; superseded: boolean }

/** The chat and workspace whose pins apply; `goalId` adds those of the chat's objective. */
export type ChatContextScopeKeys = { session: string; workspace: string }

function scopeKey(
  scope: ChatContextScope,
  keys: ChatContextScopeKeys,
  goalId: string | undefined
): string | undefined {
  switch (scope) {
    case 'workspace':
      return keys.workspace
    case 'objective':
      return goalId
    case 'chat':
      return keys.session
  }
}

export class ChatContextRecords {
  private prepared: Database.Database | null = null

  constructor(private readonly database: () => JournalHostDatabase) {}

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

  /** One change, whole or not at all; undefined when the database can't take it. */
  change<T>(run: (rows: ChatContextRows) => T): T | undefined {
    return this.open()?.transaction((db) => run(new ChatContextRows(db)))
  }

  read<T>(run: (rows: ChatContextRows) => T): T | undefined {
    const database = this.open()
    return database ? run(new ChatContextRows(database.db)) : undefined
  }

  /** Gives a fork the chat's goal and its own pins. Workspace pins already apply to both. */
  carry(from: string, to: string): void {
    this.change((rows) => rows.carry(from, to))
  }

  /** Drops a purged chat's rows, and the objective pins no chat can reach any more. */
  forget(sessionId: string): void {
    this.change((rows) => rows.forget(sessionId))
  }
}

/** The statements, all on one connection so a change can use several in one transaction. */
class ChatContextRows {
  constructor(private readonly db: Database.Database) {}

  /** Newest last; at most one isn't superseded. */
  goals(sessionId: string): ChatContextGoal[] {
    return this.db
      .prepare(
        'SELECT goal_id, text, revision, superseded FROM journal_context_goals WHERE session_id=? ORDER BY revision'
      )
      .all(sessionId)
      .map((row) => ({
        id: String(row.goal_id),
        text: String(row.text),
        revision: Number(row.revision),
        superseded: row.superseded === 1
      }))
  }

  goal(sessionId: string): ChatContextGoal | undefined {
    return this.goals(sessionId).findLast(({ superseded }) => !superseded)
  }

  /** Every pin the chat's next request may hold, oldest first. */
  pins(keys: ChatContextScopeKeys): ChatContextPin[] {
    const goalId = this.goal(keys.session)?.id
    return this.db
      .prepare(
        `SELECT * FROM journal_context_pins
         WHERE (scope='workspace' AND scope_key=?) OR (scope='chat' AND scope_key=?)
            OR (scope='objective' AND scope_key=?)
         ORDER BY rowid`
      )
      .all(keys.workspace, keys.session, goalId ?? '')
      .flatMap((row) => {
        const scope = CHAT_CONTEXT_SCOPES.find((known) => known === row.scope)
        const section = CHAT_CONTEXT_SECTIONS.find((known) => known === row.section)
        return scope && section
          ? [
              {
                scope,
                section,
                scopeKey: String(row.scope_key),
                id: String(row.pin_id),
                text: String(row.text),
                author: row.author === 'agent' ? ('agent' as const) : ('user' as const),
                ...(row.source ? { source: JSON.parse(String(row.source)) } : {}),
                required: row.required === 1,
                suggested: row.suggested === 1,
                revision: Number(row.revision)
              }
            ]
          : []
      })
  }

  keyOf(scope: ChatContextScope, keys: ChatContextScopeKeys): string | undefined {
    return scopeKey(scope, keys, this.goal(keys.session)?.id)
  }

  addPin(pin: ChatContextPin): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO journal_context_pins
         (scope, scope_key, pin_id, section, text, author, source, required, suggested, revision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        pin.scope,
        pin.scopeKey,
        pin.id,
        pin.section,
        pin.text,
        pin.author,
        pin.source ? JSON.stringify(pin.source) : null,
        pin.required ? 1 : 0,
        pin.suggested ? 1 : 0,
        pin.revision
      )
  }

  /** A person's words now, whoever wrote it first. */
  revisePin({ scope, scopeKey: key, id }: ChatContextPin, text: string, required: boolean): void {
    this.db
      .prepare(
        `UPDATE journal_context_pins
         SET text=?, required=?, author='user', suggested=0, revision=revision+1
         WHERE scope=? AND scope_key=? AND pin_id=?`
      )
      .run(text, required ? 1 : 0, scope, key, id)
  }

  removePin({ scope, scopeKey: key, id }: ChatContextPin): void {
    this.db
      .prepare('DELETE FROM journal_context_pins WHERE scope=? AND scope_key=? AND pin_id=?')
      .run(scope, key, id)
  }

  setGoal(sessionId: string, goal: { id: string; text: string } | null): void {
    const known = this.goals(sessionId)
    if (goal && known.some(({ id }) => id === goal.id)) {
      return
    }
    this.db
      .prepare('UPDATE journal_context_goals SET superseded=1 WHERE session_id=?')
      .run(sessionId)
    if (goal) {
      this.addGoal(sessionId, {
        ...goal,
        revision: (known.at(-1)?.revision ?? 0) + 1,
        superseded: false
      })
    }
  }

  private addGoal(sessionId: string, goal: ChatContextGoal): void {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO journal_context_goals (session_id, goal_id, text, revision, superseded) VALUES (?, ?, ?, ?, ?)'
      )
      .run(sessionId, goal.id, goal.text, goal.revision, goal.superseded ? 1 : 0)
  }

  carry(from: string, to: string): void {
    const goal = this.goal(from)
    if (goal) {
      this.addGoal(to, goal)
    }
    const own = this.pins({ session: from, workspace: '' })
    for (const pin of own) {
      if (pin.scope === 'chat' && !pin.suggested) {
        this.addPin({ ...pin, scopeKey: to })
      }
    }
  }

  forget(sessionId: string): void {
    this.db.prepare('DELETE FROM journal_context_goals WHERE session_id=?').run(sessionId)
    this.db
      .prepare("DELETE FROM journal_context_pins WHERE scope='chat' AND scope_key=?")
      .run(sessionId)
    this.db
      .prepare(
        `DELETE FROM journal_context_pins
         WHERE scope='objective' AND scope_key NOT IN (SELECT goal_id FROM journal_context_goals)`
      )
      .run()
  }
}
