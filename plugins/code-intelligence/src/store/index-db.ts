import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** Raise this when stored rows change shape. An index can be rebuilt, so old ones are dropped. */
export const INDEX_SCHEMA_VERSION = 3

/** IDs are never used twice, so a refresh can't publish into rows that replaced the ones it knew. */
const SCHEMA_SQL = `
CREATE TABLE partitions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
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
  id INTEGER PRIMARY KEY AUTOINCREMENT,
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

CREATE TABLE link_keys (
  shard INTEGER NOT NULL REFERENCES shards(id) ON DELETE CASCADE,
  key INTEGER NOT NULL,
  PRIMARY KEY (shard, key)
) STRICT, WITHOUT ROWID;
CREATE INDEX link_keys_key ON link_keys(key);

CREATE TABLE contracts (
  shard INTEGER NOT NULL REFERENCES shards(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  role TEXT NOT NULL,
  transport TEXT NOT NULL,
  name TEXT NOT NULL,
  literal INTEGER NOT NULL,
  digest TEXT,
  provider TEXT,
  version INTEGER,
  path TEXT,
  symbol TEXT,
  line INTEGER NOT NULL,
  PRIMARY KEY (shard, at)
) STRICT, WITHOUT ROWID;
CREATE INDEX contracts_digest ON contracts(digest, role);

CREATE TABLE review_contexts (
  id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  body TEXT NOT NULL,
  used_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, id)
) STRICT;
`

/** One database file. Data of an older version is dropped, and a damaged file starts over empty. */
export type DatabaseFormat = {
  file: string
  version: number
  schema: string
  /** Children before their parents. */
  tables: readonly string[]
}

const INDEX_FORMAT: DatabaseFormat = {
  file: 'code-intelligence.db',
  version: INDEX_SCHEMA_VERSION,
  schema: SCHEMA_SQL,
  tables: ['review_contexts', 'contracts', 'link_keys', 'modules', 'shards', 'partitions']
}

export class UnsupportedIndexVersion extends Error {
  constructor(version: number) {
    super(`Code Intelligence data has a newer format (${version}). Update the plugin.`)
    this.name = 'UnsupportedIndexVersion'
  }
}

class DamagedIndex extends Error {}

/** SQLITE_CORRUPT or SQLITE_NOTADB, or a check that found the same. */
function isDamaged(error: unknown): boolean {
  return (
    error instanceof DamagedIndex ||
    (error instanceof Error && 'errcode' in error && [11, 26].includes(Number(error.errcode)))
  )
}

export function openIndexDb(profileDirectory: string): DatabaseSync {
  // Every index can be built again, so a damaged file must not disable the plugin for good.
  return openDatabase(profileDirectory, INDEX_FORMAT)
}

export function openDatabase(profileDirectory: string, format: DatabaseFormat): DatabaseSync {
  mkdirSync(profileDirectory, { recursive: true, mode: 0o700 })
  const file = join(profileDirectory, format.file)
  try {
    return openFile(file, format)
  } catch (error) {
    if (!isDamaged(error)) {
      throw error
    }
    for (const suffix of ['', '-wal', '-shm']) {
      rmSync(`${file}${suffix}`, { force: true })
    }
    return openFile(file, format)
  }
}

function openFile(file: string, format: DatabaseFormat): DatabaseSync {
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout = 2000')
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    if (version > format.version) {
      throw new UnsupportedIndexVersion(version)
    }
    if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') {
      throw new DamagedIndex()
    }
    // Purged names and digests must not linger in free pages.
    db.exec('PRAGMA secure_delete = ON')
    // Losing the last writes in a power cut costs a rebuild, never a wrong index.
    db.exec('PRAGMA synchronous = NORMAL')
    if (version < format.version) {
      db.exec('PRAGMA auto_vacuum = INCREMENTAL')
      db.exec('PRAGMA journal_mode = WAL')
      db.exec('PRAGMA foreign_keys = OFF')
      inTransaction(db, () => {
        for (const table of format.tables) {
          db.exec(`DROP TABLE IF EXISTS ${table}`)
        }
        db.exec(format.schema)
        db.exec(`PRAGMA user_version = ${format.version}`)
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
