import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const RESOURCES_DB_VERSION = 1

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS resources (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  identity TEXT NOT NULL,
  source_json TEXT NOT NULL,
  user_json TEXT NOT NULL,
  provenance_json TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, id),
  UNIQUE (host_id, project_key, identity)
) STRICT;
CREATE INDEX IF NOT EXISTS resources_newest
  ON resources(host_id, project_key, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS receipts (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, operation_id)
) STRICT;
`

export class UnsupportedStoreVersion extends Error {
  constructor(version: number) {
    super(`Project Resources data has a newer format (${version}). Update the plugin.`)
    this.name = 'UnsupportedStoreVersion'
  }
}

export function openResourcesDb(profileDirectory: string): DatabaseSync {
  mkdirSync(profileDirectory, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(profileDirectory, 'project-resources.db'))
  try {
    db.exec('PRAGMA busy_timeout = 2000')
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    if (version > RESOURCES_DB_VERSION) {
      throw new UnsupportedStoreVersion(version)
    }
    if (version < RESOURCES_DB_VERSION) {
      db.exec('PRAGMA journal_mode = WAL')
      inTransaction(db, () => {
        db.exec(SCHEMA_SQL)
        db.exec(`PRAGMA user_version = ${RESOURCES_DB_VERSION}`)
      })
    }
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
