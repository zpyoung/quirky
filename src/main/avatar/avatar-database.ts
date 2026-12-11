import type Database from '../sqlite/sync-database'
import { withReentrantImmediateTransaction } from '../fork-heimdall/transaction-scope'
import {
  ScopedSqliteDatabase,
  type ScopedDatabaseDirectorySource
} from '../fork-heimdall/scoped-sqlite-database'

export const AVATAR_DATABASE_SCHEMA_VERSION = 3
export const AVATAR_DATABASE_BUSY_TIMEOUT_MS = 5_000

const AVATAR_SCHEMA_V1_SQL = `
CREATE TABLE avatar_log (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  at_ms INTEGER NOT NULL,
  kind TEXT NOT NULL,
  target_json TEXT,
  body_json TEXT NOT NULL
);
CREATE INDEX avatar_log_at ON avatar_log (at_ms);

CREATE TABLE avatar_rules (
  id TEXT PRIMARY KEY,
  rule_json TEXT NOT NULL,
  state TEXT NOT NULL,
  updated_ms INTEGER NOT NULL
);

CREATE TABLE avatar_directives (
  id TEXT PRIMARY KEY,
  directive_json TEXT NOT NULL,
  until_ms INTEGER,
  cleared_ms INTEGER
);

CREATE TABLE avatar_inbox_items (
  id TEXT PRIMARY KEY,
  host_id TEXT NOT NULL,
  remote_item_id TEXT,
  state TEXT NOT NULL,
  deadline_ms INTEGER NOT NULL,
  item_json TEXT NOT NULL
);
CREATE INDEX avatar_inbox_items_state ON avatar_inbox_items (state, deadline_ms);
CREATE INDEX avatar_inbox_items_remote ON avatar_inbox_items (host_id, remote_item_id);
CREATE INDEX avatar_inbox_items_hold_key ON avatar_inbox_items (json_extract(item_json, '$.holdKey'));

CREATE TABLE avatar_checks (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  at_ms INTEGER NOT NULL,
  check_json TEXT NOT NULL
);
CREATE INDEX avatar_checks_at ON avatar_checks (at_ms);

CREATE TABLE avatar_batches (
  batch_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  item_ids_json TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  sent_ms INTEGER
);

CREATE TABLE avatar_deliveries (
  item_id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  notification_id TEXT,
  delivered_ms INTEGER NOT NULL
);

CREATE TABLE avatar_targets (
  target_key TEXT PRIMARY KEY,
  target_json TEXT NOT NULL,
  first_ms INTEGER NOT NULL,
  last_ms INTEGER NOT NULL,
  active INTEGER NOT NULL CHECK (active IN (0, 1))
);
`

const AVATAR_SCHEMA_V2_SQL = 'ALTER TABLE avatar_batches ADD COLUMN dismissed_ms INTEGER;'
const AVATAR_SCHEMA_V3_SQL = 'ALTER TABLE avatar_batches ADD COLUMN dismissal_confirmed_ms INTEGER;'

/** Lazily owns the profile-scoped avatar database: log, rules, directives, inbox, checks and delivery. */
export class AvatarDatabase {
  private readonly scoped: ScopedSqliteDatabase

  constructor(profileDirectory: ScopedDatabaseDirectorySource) {
    this.scoped = new ScopedSqliteDatabase({
      profileDirectory,
      supportsInMemory: true,
      subdirectory: 'fork-avatar',
      filename: 'avatar.db',
      schemaVersion: AVATAR_DATABASE_SCHEMA_VERSION,
      migrations: [AVATAR_SCHEMA_V1_SQL, AVATAR_SCHEMA_V2_SQL, AVATAR_SCHEMA_V3_SQL],
      busyTimeoutMs: AVATAR_DATABASE_BUSY_TIMEOUT_MS,
      missingDirectoryMessage: 'Avatar persistence requires a profile storage directory',
      readOnlyMessage: 'Avatar database schema is newer than this build; database is read-only'
    })
  }

  connection(): Database.Database {
    return this.scoped.connection()
  }

  isReadOnly(): boolean {
    return this.scoped.isReadOnly()
  }

  assertWritable(): void {
    this.scoped.assertWritable()
  }

  /**
   * Runs `body` in one immediate write transaction, so a multi-row change lands whole or not at
   * all. Nests: stores call it per write, and a caller spanning several stores wraps them in one.
   */
  write<T>(body: (db: Database.Database) => T): T {
    this.assertWritable()
    const db = this.connection()
    return withReentrantImmediateTransaction(db, () => body(db))
  }

  close(): void {
    this.scoped.close()
  }
}

/** JSON text parsed to unknown, or undefined when it isn't JSON, so a bad row is skipped rather than fatal. */
export function parseStoredJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
