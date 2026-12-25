// What a chat's Pi extension reported, and what the host told it to do, on the chat journal
// database. A row is written before it is acknowledged or sent, so a lost answer leaves a trace.

import { createHash } from 'node:crypto'
import type Database from '../../sqlite/sync-database'
import type { JournalHostDatabase } from '../../native-chat/agent-session-journal/journal-host-database'
import { EditVersions } from './edit-versions'
import { KeptOutputs } from './kept-outputs'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_harness_events (
  session_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  module TEXT NOT NULL,
  name TEXT NOT NULL,
  turn_id TEXT,
  payload TEXT NOT NULL,
  digest TEXT NOT NULL,
  PRIMARY KEY (session_id, event_id)
);
CREATE TABLE IF NOT EXISTS journal_harness_commands (
  session_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  module TEXT NOT NULL,
  name TEXT NOT NULL,
  params TEXT NOT NULL,
  PRIMARY KEY (session_id, command_id)
);
`

/** Far above any real chat; past it an event is refused aloud rather than an old one dropped. */
export const HARNESS_EVENTS_PER_CHAT = 5_000

/** Enough for every question of a chat that a person may still answer. */
const REMEMBERED_PER_NAME = 50

export type HarnessEventRecord = {
  id: string
  module: string
  name: string
  turnId: string | null
  payload: unknown
}
/** A command with no answer yet: nobody knows whether it ran. Its answer removes the row. */
export type HarnessCommandRecord = { id: string; module: string; name: string; params: unknown }

function eventDigest({ module, name, turnId, payload }: HarnessEventRecord): string {
  return createHash('sha256')
    .update(JSON.stringify([module, name, turnId, payload]))
    .digest('hex')
}

export class HarnessBridgeRecords {
  private prepared: Database.Database | null = null
  /** The tool output a chat's requests left out. */
  readonly keptOutputs: KeptOutputs
  /** What the agent's edit tools made of the chat's files. */
  readonly editVersions: EditVersions

  constructor(
    private readonly database: () => JournalHostDatabase,
    private readonly eventLimit = HARNESS_EVENTS_PER_CHAT
  ) {
    this.keptOutputs = new KeptOutputs(database)
    this.editVersions = new EditVersions(database)
  }

  private db(): Database.Database | null {
    const database = this.database()
    if (database.readOnly || database.isClosed) {
      return null
    }
    const { db } = database
    if (this.prepared !== db) {
      db.exec(SCHEMA)
      this.prepared = db
    }
    return db
  }

  /** `conflict`: the id already names something else. Only `stored` is news. With `keepLatest` the
   *  oldest events of that name make way for it; `join` stores it with what the last one said. */
  addEvent(
    sessionId: string,
    event: HarnessEventRecord,
    keepLatest?: number,
    join?: (earlier: unknown, latest: unknown) => unknown
  ): 'stored' | 'duplicate' | 'conflict' | 'full' | 'unavailable' {
    const db = this.db()
    if (!db) {
      return 'unavailable'
    }
    const digest = eventDigest(event)
    const known = db
      .prepare('SELECT digest FROM journal_harness_events WHERE session_id=? AND event_id=?')
      .get(sessionId, event.id)
    if (known) {
      return known.digest === digest ? 'duplicate' : 'conflict'
    }
    const held = db
      .prepare('SELECT COUNT(*) AS held FROM journal_harness_events WHERE session_id=?')
      .get(sessionId)
    if (Number(held?.held) >= this.eventLimit) {
      return 'full'
    }
    const earlier = join && this.eventPayloads(sessionId, event.module, event.name).at(-1)
    const payload = join && earlier !== undefined ? join(earlier, event.payload) : event.payload
    db.prepare(
      'INSERT INTO journal_harness_events (session_id, event_id, module, name, turn_id, payload, digest) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(
      sessionId,
      event.id,
      event.module,
      event.name,
      event.turnId,
      JSON.stringify(payload),
      digest
    )
    if (keepLatest !== undefined) {
      db.prepare(
        `DELETE FROM journal_harness_events WHERE session_id=? AND module=? AND name=? AND rowid NOT IN (
           SELECT rowid FROM journal_harness_events WHERE session_id=? AND module=? AND name=?
           ORDER BY rowid DESC LIMIT ?)`
      ).run(sessionId, event.module, event.name, sessionId, event.module, event.name, keepLatest)
    }
    return 'stored'
  }

  /** Keeps a host module's own value, read back as its event of that name. The first one stays. */
  remember(sessionId: string, module: string, name: string, id: string, payload: unknown): void {
    const event = { id: `${module}:${name}:${id}`, module, name, turnId: null, payload }
    this.addEvent(sessionId, event, REMEMBERED_PER_NAME)
  }

  /** Every payload a chat's module reported under `name`, oldest first. */
  eventPayloads(sessionId: string, module: string, name: string): unknown[] {
    const rows =
      this.db()
        ?.prepare(
          'SELECT payload FROM journal_harness_events WHERE session_id=? AND module=? AND name=? ORDER BY rowid'
        )
        .all(sessionId, module, name) ?? []
    return rows.map((row): unknown => JSON.parse(String(row.payload)))
  }

  /** False when it could not be stored, and so must not be sent. */
  addCommand(sessionId: string, command: HarnessCommandRecord): boolean {
    const added = this.db()
      ?.prepare(
        'INSERT INTO journal_harness_commands (session_id, command_id, module, name, params) VALUES (?, ?, ?, ?, ?)'
      )
      .run(sessionId, command.id, command.module, command.name, JSON.stringify(command.params))
    return added !== undefined
  }

  /** Commands no answer has settled, oldest first; null when the database can't say. */
  unconfirmedCommands(sessionId: string): HarnessCommandRecord[] | null {
    const db = this.db()
    if (!db) {
      return null
    }
    return db
      .prepare(
        'SELECT command_id, module, name, params FROM journal_harness_commands WHERE session_id=? ORDER BY rowid'
      )
      .all(sessionId)
      .map((row) => ({
        id: String(row.command_id),
        module: String(row.module),
        name: String(row.name),
        params: JSON.parse(String(row.params))
      }))
  }

  /** Settles a command once; false when it was already settled or never sent. */
  settleCommand(sessionId: string, id: string): boolean {
    const settled = this.db()
      ?.prepare('DELETE FROM journal_harness_commands WHERE session_id=? AND command_id=?')
      .run(sessionId, id)
    return Number(settled?.changes ?? 0) > 0
  }

  /** Drops a purged chat's rows. Throws when it could not, so the caller can try again. */
  forget(sessionId: string): void {
    const db = this.db()
    db?.prepare('DELETE FROM journal_harness_events WHERE session_id=?').run(sessionId)
    db?.prepare('DELETE FROM journal_harness_commands WHERE session_id=?').run(sessionId)
    this.keptOutputs.forget(sessionId)
    this.editVersions.forget(sessionId)
  }
}
