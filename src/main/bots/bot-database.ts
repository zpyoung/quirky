import type Database from '../sqlite/sync-database'
import { withReentrantImmediateTransaction } from '../fork-heimdall/transaction-scope'
import {
  ScopedSqliteDatabase,
  type ScopedDatabaseDirectorySource
} from '../fork-heimdall/scoped-sqlite-database'

export const BOT_DATABASE_SCHEMA_VERSION = 10
export const BOTS_DIRECTORY = 'fork-bots'

const BOT_SCHEMA_V1_SQL = `
CREATE TABLE bots (
  id TEXT PRIMARY KEY,
  bot_json TEXT NOT NULL,
  deleted_ms INTEGER NULL,
  updated_ms INTEGER NOT NULL
);
CREATE TABLE bot_chats (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  session_id TEXT NULL,
  last_ms INTEGER NOT NULL,
  chat_json TEXT NOT NULL
);
CREATE INDEX bot_chats_bot ON bot_chats (bot_id, last_ms);
CREATE UNIQUE INDEX bot_chats_session ON bot_chats (session_id) WHERE session_id IS NOT NULL;
CREATE TABLE bot_items (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  status TEXT NOT NULL,
  updated_ms INTEGER NOT NULL,
  item_json TEXT NOT NULL,
  UNIQUE (bot_id, number)
);
CREATE INDEX bot_items_status ON bot_items (bot_id, status);
CREATE TABLE bot_item_activity (
  seq INTEGER PRIMARY KEY,
  item_id TEXT NOT NULL,
  at_ms INTEGER NOT NULL,
  activity_json TEXT NOT NULL
);
CREATE INDEX bot_item_activity_item ON bot_item_activity (item_id, seq);
CREATE TABLE bot_waits (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  item_id TEXT NULL,
  state TEXT NOT NULL,
  due_ms INTEGER NOT NULL,
  wait_json TEXT NOT NULL
);
CREATE INDEX bot_waits_due ON bot_waits (state, due_ms);
CREATE INDEX bot_waits_bot ON bot_waits (bot_id, state);
CREATE TABLE bot_targets (
  bot_id TEXT NOT NULL,
  target_key TEXT NOT NULL,
  target_json TEXT NOT NULL,
  first_ms INTEGER NOT NULL,
  last_ms INTEGER NOT NULL,
  PRIMARY KEY (bot_id, target_key)
);
CREATE TABLE bot_usage (
  bot_id TEXT PRIMARY KEY,
  turns INTEGER NOT NULL,
  wakes INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL
);
CREATE TABLE bot_drafts (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  draft_json TEXT NOT NULL
);
CREATE TABLE bot_memory_history (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  at_ms INTEGER NOT NULL,
  row_json TEXT NOT NULL
);
CREATE INDEX bot_memory_history_bot ON bot_memory_history (bot_id, at_ms);
CREATE TABLE bot_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL
);
`

// Keep channel sessions out of the Phase 1 registry: an older build would grant them owner rights.
const BOT_SCHEMA_V2_SQL = `
CREATE TABLE bot_channel_chats (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  session_id TEXT NULL,
  last_ms INTEGER NOT NULL,
  chat_json TEXT NOT NULL,
  binding_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  UNIQUE(bot_id, binding_id, thread_id)
);
CREATE INDEX bot_channel_chats_bot ON bot_channel_chats (bot_id, last_ms);
CREATE UNIQUE INDEX bot_channel_chats_session ON bot_channel_chats (session_id) WHERE session_id IS NOT NULL;
CREATE VIEW all_bot_chats AS
  SELECT id, bot_id, session_id, last_ms, chat_json FROM bot_chats
  UNION ALL
  SELECT id, bot_id, session_id, last_ms, chat_json FROM bot_channel_chats;
CREATE TABLE bot_retired_channel_sessions (session_id TEXT PRIMARY KEY);
CREATE TABLE bot_channel_receipts (
  bot_id TEXT NOT NULL,
  binding_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  PRIMARY KEY (bot_id, binding_id, event_id)
);
CREATE TABLE bot_memory_proposals (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  at_ms INTEGER NOT NULL,
  row_json TEXT NOT NULL
);
CREATE INDEX bot_memory_proposals_bot ON bot_memory_proposals (bot_id, at_ms);
`

const BOT_SCHEMA_V3_SQL = `
ALTER TABLE bot_retired_channel_sessions ADD COLUMN bot_id TEXT;
ALTER TABLE bot_retired_channel_sessions ADD COLUMN binding_id TEXT;
ALTER TABLE bot_retired_channel_sessions ADD COLUMN thread_id TEXT;
CREATE INDEX bot_retired_channel_bindings ON bot_retired_channel_sessions (bot_id, binding_id);
CREATE TABLE bot_channel_session_purges (
  kind TEXT NOT NULL CHECK (kind IN ('session', 'item')),
  subject_id TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (kind, subject_id)
);
CREATE TABLE bot_slack_refusals (
  workspace_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  next_ms INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, sender_id)
);
CREATE INDEX bot_slack_refusals_expiry ON bot_slack_refusals (next_ms);
`

const BOT_SCHEMA_V4_SQL = `
ALTER TABLE bot_retired_channel_sessions ADD COLUMN origin TEXT CHECK (origin IN ('owner', 'outsider'));
`

const BOT_SCHEMA_V5_SQL = `
CREATE TABLE bot_workers (
  host_id TEXT NOT NULL,
  pane_key TEXT NOT NULL,
  session_id TEXT NULL,
  bot_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  worker_json TEXT NOT NULL,
  PRIMARY KEY (host_id, pane_key)
);
CREATE INDEX bot_workers_by_chat ON bot_workers (bot_id, chat_id);
CREATE UNIQUE INDEX bot_workers_by_session ON bot_workers (host_id, session_id)
  WHERE session_id IS NOT NULL;
DELETE FROM bot_settings AS cursor
WHERE substr(cursor.key, 1, length('slack-cursor:')) = 'slack-cursor:'
  AND NOT EXISTS (
    SELECT 1 FROM bot_settings AS binding
    WHERE substr(binding.key, 1, length('slack-binding:')) = 'slack-binding:'
      AND CASE WHEN json_valid(binding.value_json) THEN json_extract(binding.value_json, '$.id') END
         = substr(cursor.key, length('slack-cursor:') + 1)
  );
`

// Older readers must not resolve these tool-free sessions as ordinary owner chats.
const BOT_SCHEMA_V6_SQL = `
CREATE TABLE bot_review_chats (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  session_id TEXT NULL,
  last_ms INTEGER NOT NULL,
  chat_json TEXT NOT NULL
);
CREATE INDEX bot_review_chats_bot ON bot_review_chats (bot_id, last_ms);
CREATE UNIQUE INDEX bot_review_chats_session ON bot_review_chats (session_id) WHERE session_id IS NOT NULL;
CREATE VIEW current_bot_chats AS
  SELECT id, bot_id, session_id, last_ms, chat_json FROM all_bot_chats
  UNION ALL
  SELECT id, bot_id, session_id, last_ms, chat_json FROM bot_review_chats;
`

// one PR state per PR shared by all bots, and the last bot message per session for the rate floor
const BOT_SCHEMA_V7_SQL = `
CREATE TABLE IF NOT EXISTS bot_pr_snapshots (
  pr_key TEXT PRIMARY KEY,
  snapshot_json TEXT NOT NULL,
  updated_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_session_messages (
  target_key TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  at_ms INTEGER NOT NULL
);
`

// Items a workflow hands over carry the step key, and delivery records what reached the bot.
const BOT_SCHEMA_V8_SQL = `
ALTER TABLE bot_items ADD COLUMN external_key TEXT NULL;
ALTER TABLE bot_items ADD COLUMN workflow_attempt INTEGER NULL;
ALTER TABLE bot_items ADD COLUMN workflow_lineage_json TEXT NULL;
ALTER TABLE bot_items ADD COLUMN workflow_text TEXT NULL;
ALTER TABLE bot_items ADD COLUMN delivery_state TEXT NULL;
ALTER TABLE bot_items ADD COLUMN delivery_session_id TEXT NULL;
ALTER TABLE bot_items ADD COLUMN delivery_chat_id TEXT NULL;
CREATE UNIQUE INDEX bot_items_open_external_key ON bot_items (external_key)
  WHERE external_key IS NOT NULL
    AND status IN ('planned', 'working', 'waiting', 'needs-you', 'snoozed');
`

const LEGACY_QUEUE_ENTRY = `coalesce(CASE WHEN q.type = 'object' THEN
      json_extract(q.value, '$.botId') = substr(s.key, 7)
      AND json_type(q.value, '$.text') = 'text'
      AND json_type(q.value, '$.title') = 'text'
      AND json_type(q.value, '$.kind') = 'text' END, 0)`

// One row per occurrence Quirky took in; the legacy `queue:<botId>` arrays move here exactly once,
// in order, and a malformed entry stays visible as a dead row instead of being guessed at.
const BOT_SCHEMA_V9_SQL = `
CREATE TABLE bot_deliveries (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  bot_id TEXT NOT NULL,
  occurrence_key TEXT NOT NULL,
  source TEXT NOT NULL,
  lane TEXT NOT NULL,
  trigger_json TEXT NOT NULL,
  input_hash TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL CHECK (state IN
    ('ready', 'retry', 'leased', 'dispatching', 'accepted', 'unknown', 'dead', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  epoch INTEGER NOT NULL DEFAULT 0 CHECK (epoch >= 0),
  available_ms INTEGER NOT NULL,
  deadline_ms INTEGER NULL,
  submission_id TEXT NOT NULL UNIQUE,
  session_id TEXT NULL,
  operation_id TEXT NULL,
  receiver TEXT NULL CHECK (receiver IS NULL OR receiver IN ('claude', 'mercury')),
  lease_owner TEXT NULL,
  lease_until_ms INTEGER NULL,
  receipt_json TEXT NULL,
  error_code TEXT NULL,
  wake_charged INTEGER NOT NULL DEFAULT 0 CHECK (wake_charged IN (0, 1)),
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  UNIQUE (bot_id, occurrence_key),
  CHECK ((state IN ('leased', 'dispatching')) =
    (lease_owner IS NOT NULL AND lease_until_ms IS NOT NULL)),
  CHECK (state <> 'accepted' OR receipt_json IS NOT NULL)
);
CREATE INDEX bot_deliveries_due ON bot_deliveries (bot_id, state, available_ms, seq);
CREATE UNIQUE INDEX bot_deliveries_lane ON bot_deliveries (bot_id, lane)
  WHERE state IN ('leased', 'dispatching', 'unknown');
INSERT INTO bot_deliveries (id, bot_id, occurrence_key, source, lane, trigger_json, state,
  available_ms, submission_id, error_code, created_ms, updated_ms)
SELECT 'bdel_legacy_' || lower(hex(randomblob(10))), substr(s.key, 7), 'legacy:' || q.key, 'legacy',
  CASE
    WHEN NOT (${LEGACY_QUEUE_ENTRY}) THEN 'solo:legacy:' || q.key
    WHEN json_type(q.value, '$.chatId') = 'text' THEN 'chat:' || json_extract(q.value, '$.chatId')
    WHEN json_type(q.value, '$.channel') = 'object' THEN 'thread:'
      || json_extract(q.value, '$.channel.bindingId') || ':' || json_extract(q.value, '$.channel.threadId')
    WHEN json_type(q.value, '$.itemId') = 'text' THEN 'item:' || json_extract(q.value, '$.itemId')
    WHEN json_extract(q.value, '$.kind') = 'home' THEN 'home'
    ELSE 'solo:legacy:' || q.key
  END,
  q.value,
  CASE WHEN ${LEGACY_QUEUE_ENTRY} THEN 'ready' ELSE 'dead' END,
  0, 'bdlv_legacy_' || lower(hex(randomblob(16))),
  CASE WHEN ${LEGACY_QUEUE_ENTRY} THEN NULL ELSE 'malformed' END,
  0, 0
FROM bot_settings AS s, json_each(CASE WHEN json_valid(s.value_json)
    AND json_type(s.value_json) = 'array' THEN s.value_json ELSE '[]' END) AS q
WHERE substr(s.key, 1, 6) = 'queue:'
ORDER BY s.key, q.key;
INSERT INTO bot_deliveries (id, bot_id, occurrence_key, source, lane, trigger_json, state,
  available_ms, submission_id, error_code, created_ms, updated_ms)
SELECT 'bdel_legacy_' || lower(hex(randomblob(10))), substr(s.key, 7), 'legacy:malformed', 'legacy',
  'solo:legacy:malformed', s.value_json, 'dead', 0, 'bdlv_legacy_' || lower(hex(randomblob(16))),
  'malformed', 0, 0
FROM bot_settings AS s
WHERE substr(s.key, 1, 6) = 'queue:'
  AND NOT (json_valid(s.value_json) AND json_type(s.value_json) = 'array');
DELETE FROM bot_settings WHERE substr(key, 1, 6) = 'queue:';
`

// Assignments on bot items: one row per stable ID, its single accepted result, commit-bound
// evidence, the workers each attempt launched, and the wakes owed, all written with the change.
const BOT_SCHEMA_V10_SQL = `
CREATE TABLE bot_assignments (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  item_id TEXT NOT NULL UNIQUE,
  parent_id TEXT NULL,
  root_id TEXT NOT NULL,
  depth INTEGER NOT NULL CHECK (depth >= 0),
  workstream_id TEXT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'done', 'canceled')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  attempt INTEGER NOT NULL DEFAULT 1 CHECK (attempt >= 1),
  input_hash TEXT NOT NULL,
  assignment_json TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  CHECK ((parent_id IS NULL) = (depth = 0))
);
CREATE INDEX bot_assignments_parent ON bot_assignments (parent_id);
CREATE INDEX bot_assignments_root ON bot_assignments (root_id);
CREATE INDEX bot_assignments_bot ON bot_assignments (bot_id, state);
CREATE INDEX bot_assignments_workstream ON bot_assignments (workstream_id)
  WHERE workstream_id IS NOT NULL;
CREATE TABLE bot_assignment_results (
  assignment_id TEXT NOT NULL,
  result_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  input_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('accepted', 'superseded')),
  result_json TEXT NOT NULL,
  at_ms INTEGER NOT NULL,
  PRIMARY KEY (assignment_id, result_id)
);
CREATE UNIQUE INDEX bot_assignment_results_accepted ON bot_assignment_results (assignment_id)
  WHERE state = 'accepted';
CREATE TABLE bot_assignment_evidence (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reproduction', 'review', 'checks', 'monitor')),
  commit_sha TEXT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('pass', 'fail')),
  state TEXT NOT NULL CHECK (state IN ('valid', 'stale')),
  evidence_json TEXT NOT NULL,
  at_ms INTEGER NOT NULL
);
CREATE INDEX bot_assignment_evidence_assignment ON bot_assignment_evidence (assignment_id, kind);
CREATE TABLE bot_assignment_workers (
  assignment_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  host_id TEXT NOT NULL,
  pane_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('structured', 'terminal')),
  session_id TEXT NULL,
  worktree_id TEXT NOT NULL,
  launch_handle TEXT NULL,
  launcher_session_id TEXT NULL,
  launch_proof TEXT NULL,
  claim_token TEXT NULL,
  pty_id TEXT NULL,
  agent TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN
    ('live', 'disconnected', 'unverifiable', 'stopping', 'stopped', 'stop-failed')),
  reason TEXT NULL,
  stop_attempts INTEGER NOT NULL DEFAULT 0,
  linked_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  PRIMARY KEY (assignment_id, attempt, host_id, pane_key),
  CHECK ((kind = 'structured') = (session_id IS NOT NULL))
);
CREATE INDEX bot_assignment_workers_state ON bot_assignment_workers (state);
CREATE TABLE bot_assignment_wakes (
  occurrence_key TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  assignment_id TEXT NOT NULL,
  trigger_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'sent', 'dropped')),
  created_ms INTEGER NOT NULL,
  PRIMARY KEY (bot_id, occurrence_key)
);
CREATE INDEX bot_assignment_wakes_pending ON bot_assignment_wakes (state, created_ms);
`

/** One SQL step per schema version, version 1 first. */
export const BOT_SCHEMA_MIGRATIONS: readonly string[] = [
  BOT_SCHEMA_V1_SQL,
  BOT_SCHEMA_V2_SQL,
  BOT_SCHEMA_V3_SQL,
  BOT_SCHEMA_V4_SQL,
  BOT_SCHEMA_V5_SQL,
  BOT_SCHEMA_V6_SQL,
  BOT_SCHEMA_V7_SQL,
  BOT_SCHEMA_V8_SQL,
  BOT_SCHEMA_V9_SQL,
  BOT_SCHEMA_V10_SQL
]

/**
 * Mercury preview builds numbered `bot_deliveries` as version 8 and `bot_assignments` as 9, where
 * the released ladder has the workflow item columns at 8. Such a file gains those columns and
 * resumes after the preview tables it already has, so none of its rows are rebuilt or lost.
 */
export function reconcileMercuryPreviewSchema(
  db: Database.Database,
  storedVersion: number
): number {
  if (storedVersion !== 8 && storedVersion !== 9) {
    return storedVersion
  }
  const names = (sql: string) =>
    new Set(
      db
        .prepare(sql)
        .all()
        .map((row) => String(Reflect.get(Object(row), 'name')))
    )
  const columns = names("SELECT name FROM pragma_table_info('bot_items')")
  const tables = names("SELECT name FROM sqlite_master WHERE type = 'table'")
  if (columns.has('external_key') || !tables.has('bot_deliveries')) {
    return storedVersion
  }
  db.exec(BOT_SCHEMA_V8_SQL)
  return tables.has('bot_assignments') ? 10 : 9
}

/**
 * The bots store, `fork-bots/bots.db`: definitions, chats, items and their activity, waits, the
 * targets each bot started, usage, drafts and memory history. Separate from the avatar's database,
 * so an older build that opens one never finds the other at a schema it doesn't know.
 */
export class BotDatabase {
  private readonly scoped: ScopedSqliteDatabase

  constructor(profileDirectory: ScopedDatabaseDirectorySource) {
    this.scoped = new ScopedSqliteDatabase({
      profileDirectory,
      supportsInMemory: true,
      subdirectory: BOTS_DIRECTORY,
      filename: 'bots.db',
      schemaVersion: BOT_DATABASE_SCHEMA_VERSION,
      migrations: BOT_SCHEMA_MIGRATIONS,
      reconcile: reconcileMercuryPreviewSchema,
      busyTimeoutMs: 5_000,
      missingDirectoryMessage: 'Bot persistence requires a profile storage directory',
      readOnlyMessage: 'Bot database schema is newer than this build; database is read-only'
    })
  }

  connection(): Database.Database {
    return this.scoped.connection()
  }

  /** Runs `body` in one immediate write transaction; nests. */
  write<T>(body: (db: Database.Database) => T): T {
    this.scoped.assertWritable()
    const db = this.connection()
    return withReentrantImmediateTransaction(db, () => body(db))
  }

  close(): void {
    this.scoped.close()
  }
}
