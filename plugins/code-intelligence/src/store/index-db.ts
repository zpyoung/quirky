import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** Raise this when stored rows change shape. An index can be rebuilt, so old ones are dropped. */
export const INDEX_SCHEMA_VERSION = 1

const SCHEMA_SQL = `
CREATE TABLE partitions (
  id INTEGER PRIMARY KEY,
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  view TEXT NOT NULL,
  next_ticket INTEGER NOT NULL DEFAULT 0,
  published_ticket INTEGER NOT NULL DEFAULT 0,
  generation_id TEXT,
  record TEXT,
  used_at INTEGER NOT NULL,
  UNIQUE (host_id, project_key, workspace_id, view)
) STRICT;

CREATE TABLE shards (
  id INTEGER PRIMARY KEY,
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  recipe TEXT,
  outline TEXT NOT NULL,
  body BLOB NOT NULL,
  contract BLOB,
  digest TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (host_id, project_key, kind, key)
) STRICT;
CREATE INDEX shards_recipe ON shards(host_id, project_key, recipe) WHERE recipe IS NOT NULL;
CREATE INDEX shards_bytes ON shards(bytes);

CREATE TABLE modules (
  partition_id INTEGER NOT NULL REFERENCES partitions(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  content_digest TEXT NOT NULL,
  facts INTEGER NOT NULL REFERENCES shards(id) ON DELETE CASCADE,
  links INTEGER NOT NULL REFERENCES shards(id) ON DELETE CASCADE,
  PRIMARY KEY (partition_id, path)
) STRICT, WITHOUT ROWID;
CREATE INDEX modules_facts ON modules(facts);
CREATE INDEX modules_links ON modules(links);
`

export class UnsupportedIndexVersion extends Error {
  constructor(version: number) {
    super(`Code Intelligence data has a newer format (${version}). Update the plugin.`)
    this.name = 'UnsupportedIndexVersion'
  }
}

export function openIndexDb(profileDirectory: string): DatabaseSync {
  mkdirSync(profileDirectory, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(profileDirectory, 'code-intelligence.db'))
  try {
    db.exec('PRAGMA busy_timeout = 2000')
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    if (version > INDEX_SCHEMA_VERSION) {
      throw new UnsupportedIndexVersion(version)
    }
    // Purged names and digests must not linger in free pages.
    db.exec('PRAGMA secure_delete = ON')
    // Losing the last writes in a power cut costs a rebuild, never a wrong index.
    db.exec('PRAGMA synchronous = NORMAL')
    if (version < INDEX_SCHEMA_VERSION) {
      db.exec('PRAGMA auto_vacuum = INCREMENTAL')
      db.exec('PRAGMA journal_mode = WAL')
      db.exec('PRAGMA foreign_keys = OFF')
      inTransaction(db, () => {
        db.exec(
          'DROP TABLE IF EXISTS modules; DROP TABLE IF EXISTS shards; DROP TABLE IF EXISTS partitions'
        )
        db.exec(SCHEMA_SQL)
        db.exec(`PRAGMA user_version = ${INDEX_SCHEMA_VERSION}`)
      })
    }
    db.exec('PRAGMA foreign_keys = ON')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
