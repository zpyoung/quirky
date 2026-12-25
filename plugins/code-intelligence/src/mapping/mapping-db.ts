import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { inTransaction } from '../store/index-db'

export const MAPPING_FILE = 'code-mappings.db'

/**
 * Each entry brings the file to the next version. People's decisions are nowhere else, so a step may
 * never drop them, and a file nobody here understands stays as it is.
 */
export const MAPPING_MIGRATIONS: readonly string[] = [
  `
CREATE TABLE mappings (
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  objective_id TEXT NOT NULL,
  requirement_id TEXT NOT NULL,
  scenario_id TEXT,
  requirement_revision INTEGER NOT NULL,
  requirement_digest TEXT NOT NULL,
  obligation_digest TEXT NOT NULL,
  source_digest TEXT NOT NULL,
  generation_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  evidence_version INTEGER NOT NULL,
  targets TEXT NOT NULL,
  choice INTEGER,
  replaces TEXT,
  decision TEXT NOT NULL CHECK (decision IN ('proposed','confirmed','rejected')),
  revision INTEGER NOT NULL,
  proposer TEXT NOT NULL,
  decided_on TEXT,
  confidence TEXT NOT NULL CHECK (confidence IN ('low','medium','high')),
  rationale TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
) STRICT;
CREATE INDEX mappings_obligation ON mappings(project_key, objective_id, scenario_id);
CREATE INDEX mappings_link ON mappings(link_id);

CREATE TABLE places (
  mapping_id TEXT NOT NULL,
  path TEXT NOT NULL,
  symbol TEXT,
  code TEXT
) STRICT;
CREATE INDEX places_path ON places(path, symbol);
CREATE INDEX places_code ON places(code);
CREATE INDEX places_mapping ON places(mapping_id);

CREATE TABLE events (
  mapping_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT
) STRICT;
CREATE INDEX events_mapping ON events(mapping_id, at);
`,
  'ALTER TABLE mappings ADD COLUMN expects TEXT;'
]

function versionOf(db: DatabaseSync): number {
  return Number(db.prepare('PRAGMA user_version').get()?.user_version)
}

/** Reads without writing a byte, so that a file of a newer plugin or a damaged one stays as it was. */
function isUsable(file: string, newest: number): boolean {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return (
      versionOf(db) <= newest && db.prepare('PRAGMA quick_check(1)').get()?.quick_check === 'ok'
    )
  } finally {
    db.close()
  }
}

/** The links of this profile, or null when their file can't be used. Nothing here ever deletes it. */
export function openMappingDb(
  profileDirectory: string,
  migrations: readonly string[] = MAPPING_MIGRATIONS
): DatabaseSync | null {
  let db: DatabaseSync | null = null
  try {
    mkdirSync(profileDirectory, { recursive: true, mode: 0o700 })
    const file = join(profileDirectory, MAPPING_FILE)
    if (existsSync(file) && !isUsable(file, migrations.length)) {
      return null
    }
    db = new DatabaseSync(file)
    db.exec('PRAGMA busy_timeout = 2000')
    db.exec('PRAGMA journal_mode = WAL')
    // A decision must not get lost in a power cut, nor come back after it was deleted.
    db.exec('PRAGMA synchronous = FULL')
    db.exec('PRAGMA secure_delete = ON')
    for (let version = versionOf(db); version < migrations.length; version += 1) {
      migrate(db, migrations[version]!, version + 1)
    }
    return db
  } catch {
    // The message of SQLite can quote what it read, and the rest of the plugin works without links.
    db?.close()
    return null
  }
}

function migrate(db: DatabaseSync, step: string, version: number): void {
  inTransaction(db, () => {
    db.exec(step)
    db.exec(`PRAGMA user_version = ${version}`)
  })
}
