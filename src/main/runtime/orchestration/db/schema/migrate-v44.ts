import type { OrchestrationDb } from '../orchestration-db'

const LAST_TYPE = "'heartbeat'"
const LAST_AND_NEW_TYPE = "'heartbeat', 'workstream_signal'"

/**
 * A Run may belong to a workstream, and a workstream's supervisor mails its coordinator
 * `workstream_signal` messages. Adds `runs.workstream_id` (null for every existing Run) and widens
 * the `messages.type` CHECK to admit the new type.
 */
export function migrateV44(this: OrchestrationDb, current: number): void {
  if (current >= 44) {
    return
  }
  if (!this.hasColumn('runs', 'workstream_id')) {
    this.db.exec('ALTER TABLE runs ADD COLUMN workstream_id TEXT')
  }
  if (!this.messagesTypeCheckAllowsWorkstreamSignal()) {
    widenMessagesTypeCheck.call(this)
  }
}

// SQLite cannot alter a CHECK, so the table is rebuilt from its own stored SQL: every column added
// by an earlier migration comes along, and so does every index and trigger that named it.
function widenMessagesTypeCheck(this: OrchestrationDb): void {
  const tableSql = this.db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages'")
    .get()?.sql
  if (typeof tableSql !== 'string' || !tableSql.includes(LAST_TYPE)) {
    throw new Error('messages table has no type CHECK to widen for workstream_signal')
  }
  const dependents = this.db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE tbl_name = 'messages' AND type IN ('index', 'trigger') AND sql IS NOT NULL"
    )
    .all()
    .flatMap((row) => (typeof row.sql === 'string' ? [row.sql] : []))
  const sequence = this.db
    .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'messages'")
    .get()?.seq
  const rebuilt = tableSql
    .replace(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?"?messages"?/i, 'CREATE TABLE messages_v44')
    .replace(LAST_TYPE, LAST_AND_NEW_TYPE)
  this.db.exec(`
    ${rebuilt};
    INSERT INTO messages_v44 SELECT * FROM messages;
    DROP TABLE messages;
    ALTER TABLE messages_v44 RENAME TO messages;
  `)
  for (const dependent of dependents) {
    this.db.exec(dependent)
  }
  if (typeof sequence === 'number') {
    // Keeps the AUTOINCREMENT high-water mark, so a deleted tail's sequence numbers are not reused.
    this.db
      .prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'messages'")
      .run(sequence)
  }
}
