import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const SCHEMA_V1 = `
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

const COLLECTIONS_V2 = `
ALTER TABLE resources ADD COLUMN guidance_json TEXT;
ALTER TABLE resources ADD COLUMN pinned_at INTEGER;
UPDATE resources SET version = 2 WHERE version = 1;
DROP INDEX resources_newest;
CREATE INDEX resources_listed
  ON resources(host_id, project_key, pinned_at IS NOT NULL DESC, created_at DESC, id DESC);
ALTER TABLE receipts RENAME COLUMN resource_id TO subject_id;

CREATE TABLE collections (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, id),
  UNIQUE (host_id, project_key, name)
) STRICT;

CREATE TABLE memberships (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  collection_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  label TEXT,
  note TEXT,
  position INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, id),
  UNIQUE (host_id, project_key, collection_id, resource_id),
  FOREIGN KEY (host_id, project_key, collection_id)
    REFERENCES collections(host_id, project_key, id) ON DELETE CASCADE,
  FOREIGN KEY (host_id, project_key, resource_id)
    REFERENCES resources(host_id, project_key, id) ON DELETE CASCADE
) STRICT;
CREATE INDEX memberships_in_order
  ON memberships(host_id, project_key, collection_id, position);
CREATE INDEX memberships_of_resource
  ON memberships(host_id, project_key, resource_id);
`

/** Files, folders, lines and live addresses are in `source_json`. An older plugin must not read or rewrite them. */
const FILES_V3 = 'UPDATE resources SET version = 3 WHERE version = 2;'

/**
 * A resource without a row here is indexed by the next search, so each change only deletes its row
 * and emptying the table rebuilds it.
 */
const SEARCH_V4 = `
CREATE TABLE search_index (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  fields_json TEXT NOT NULL,
  folded TEXT NOT NULL,
  PRIMARY KEY (host_id, project_key, resource_id),
  FOREIGN KEY (host_id, project_key, resource_id)
    REFERENCES resources(host_id, project_key, id) ON DELETE CASCADE
) STRICT;

CREATE TRIGGER resource_text_changed
AFTER UPDATE OF source_json, user_json, guidance_json ON resources BEGIN
  DELETE FROM search_index
  WHERE host_id = NEW.host_id AND project_key = NEW.project_key AND resource_id = NEW.id;
END;
CREATE TRIGGER membership_added AFTER INSERT ON memberships BEGIN
  DELETE FROM search_index
  WHERE host_id = NEW.host_id AND project_key = NEW.project_key AND resource_id = NEW.resource_id;
END;
CREATE TRIGGER membership_text_changed AFTER UPDATE OF purpose, label, note ON memberships BEGIN
  DELETE FROM search_index
  WHERE host_id = NEW.host_id AND project_key = NEW.project_key AND resource_id = NEW.resource_id;
END;
CREATE TRIGGER membership_removed AFTER DELETE ON memberships BEGIN
  DELETE FROM search_index
  WHERE host_id = OLD.host_id AND project_key = OLD.project_key AND resource_id = OLD.resource_id;
END;
CREATE TRIGGER collection_renamed AFTER UPDATE OF name ON collections BEGIN
  DELETE FROM search_index
  WHERE host_id = NEW.host_id AND project_key = NEW.project_key AND resource_id IN (
    SELECT resource_id FROM memberships
    WHERE host_id = NEW.host_id AND project_key = NEW.project_key AND collection_id = NEW.id);
END;
`

/** Nothing saved before this was shown to agents, so it all stays with people. */
const CAPTURES_V5 = `
ALTER TABLE resources ADD COLUMN excerpt TEXT;
ALTER TABLE resources ADD COLUMN visibility TEXT NOT NULL DEFAULT 'people';
UPDATE resources SET version = 4 WHERE version = 3;
`

/** Step `n` upgrades version `n`. A released step never changes, because it has already run. */
const UPGRADES = [SCHEMA_V1, COLLECTIONS_V2, FILES_V3, SEARCH_V4, CAPTURES_V5]

export type StoreScope = { db: DatabaseSync; projectKey: string; now: () => number }

export class UnsupportedStoreVersion extends Error {
  constructor(version: number) {
    super(`Project Resources data has a newer format (${version}). Update the plugin.`)
    this.name = 'UnsupportedStoreVersion'
  }
}

function supportedVersion(db: DatabaseSync): number {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
  if (version > UPGRADES.length) {
    throw new UnsupportedStoreVersion(version)
  }
  return version
}

/**
 * Upgrades run in one transaction, so a failed one leaves the older data usable. There is no
 * downgrade: an older plugin refuses the newer file untouched, and works again once updated.
 */
export function openResourcesDb(profileDirectory: string): DatabaseSync {
  mkdirSync(profileDirectory, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(profileDirectory, 'project-resources.db'))
  try {
    db.exec('PRAGMA busy_timeout = 2000')
    if (supportedVersion(db) < UPGRADES.length) {
      db.exec('PRAGMA journal_mode = WAL')
      inTransaction(db, () => {
        // Read again under the write lock, because another process may have upgraded it.
        for (const upgrade of UPGRADES.slice(supportedVersion(db))) {
          db.exec(upgrade)
        }
        db.exec(`PRAGMA user_version = ${UPGRADES.length}`)
      })
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function inTransaction<T>(
  db: DatabaseSync,
  work: () => T,
  kind: 'DEFERRED' | 'IMMEDIATE' = 'IMMEDIATE'
): T {
  db.exec(`BEGIN ${kind}`)
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
