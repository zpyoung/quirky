import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { INPUTS_V11 } from './frozen-input-schema'
import { AGENT_POLICIES_V12, AGENT_SUGGESTION_ACCEPTED_V13 } from './agent-policy-schema'
import { PRESETS_V10 } from './preset-schema'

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

/**
 * What a resource or a collection is linked to. The target belongs to the host or to another
 * plugin, so only its ID and last known name are kept.
 */
const ASSOCIATIONS_V6 = `
CREATE TABLE associations (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  resource_id TEXT,
  collection_id TEXT,
  target_host_id TEXT NOT NULL,
  target_namespace TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_name TEXT NOT NULL,
  purpose TEXT NOT NULL,
  note TEXT,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, id),
  CHECK ((resource_id IS NULL) <> (collection_id IS NULL)),
  UNIQUE (host_id, project_key, resource_id, target_kind, target_id, target_host_id,
    target_namespace),
  UNIQUE (host_id, project_key, collection_id, target_kind, target_id, target_host_id,
    target_namespace),
  FOREIGN KEY (host_id, project_key, resource_id)
    REFERENCES resources(host_id, project_key, id) ON DELETE CASCADE,
  FOREIGN KEY (host_id, project_key, collection_id)
    REFERENCES collections(host_id, project_key, id) ON DELETE CASCADE
) STRICT;
CREATE INDEX associations_of_target
  ON associations(host_id, project_key, target_kind, target_id, created_at, id);

CREATE VIEW resource_associations AS
  SELECT host_id, project_key, resource_id, id, NULL AS membership_id, target_host_id, target_kind,
    target_id, target_name, purpose, note, created_at
  FROM associations WHERE resource_id IS NOT NULL
  UNION ALL
  SELECT m.host_id, m.project_key, m.resource_id, a.id, m.id, a.target_host_id, a.target_kind,
    a.target_id, a.target_name, a.purpose, a.note, a.created_at
  FROM associations a JOIN memberships m ON m.host_id = a.host_id
    AND m.project_key = a.project_key AND m.collection_id = a.collection_id;

CREATE TRIGGER association_added AFTER INSERT ON associations BEGIN
  DELETE FROM search_index
  WHERE host_id = NEW.host_id AND project_key = NEW.project_key AND (
    resource_id = NEW.resource_id OR resource_id IN (
      SELECT resource_id FROM memberships WHERE host_id = NEW.host_id
        AND project_key = NEW.project_key AND collection_id = NEW.collection_id));
END;
CREATE TRIGGER association_text_changed
AFTER UPDATE OF target_name, purpose, note ON associations BEGIN
  DELETE FROM search_index
  WHERE host_id = NEW.host_id AND project_key = NEW.project_key AND (
    resource_id = NEW.resource_id OR resource_id IN (
      SELECT resource_id FROM memberships WHERE host_id = NEW.host_id
        AND project_key = NEW.project_key AND collection_id = NEW.collection_id));
END;
CREATE TRIGGER association_removed AFTER DELETE ON associations BEGIN
  DELETE FROM search_index
  WHERE host_id = OLD.host_id AND project_key = OLD.project_key AND (
    resource_id = OLD.resource_id OR resource_id IN (
      SELECT resource_id FROM memberships WHERE host_id = OLD.host_id
        AND project_key = OLD.project_key AND collection_id = OLD.collection_id));
END;
`

/**
 * A binding is what a resource points to. Replacing one keeps the earlier binding with the revision
 * it had, so work that was pinned to it can still say what it used.
 */
const BINDINGS_V7 = `
ALTER TABLE resources ADD COLUMN binding_revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE resources ADD COLUMN source_revision TEXT;
ALTER TABLE resources ADD COLUMN bound_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE resources ADD COLUMN sighting TEXT;
UPDATE resources SET version = 5, bound_at = created_at, source_revision = COALESCE(
  json_extract(source_json, '$.recordRevision'), json_extract(source_json, '$.lines.digest'))
WHERE version = 4;

CREATE TABLE replaced_bindings (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  source_json TEXT NOT NULL,
  source_revision TEXT,
  bound_at INTEGER NOT NULL,
  replaced_at INTEGER NOT NULL,
  cause TEXT NOT NULL,
  PRIMARY KEY (host_id, project_key, resource_id, revision),
  FOREIGN KEY (host_id, project_key, resource_id)
    REFERENCES resources(host_id, project_key, id) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER replaced_binding_is_final BEFORE UPDATE ON replaced_bindings BEGIN
  SELECT RAISE(ABORT, 'a replaced binding never changes');
END;

CREATE TABLE resource_health (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  state TEXT NOT NULL,
  reason TEXT,
  coverage TEXT NOT NULL,
  observed_revision TEXT,
  successor_json TEXT,
  checked_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, resource_id),
  FOREIGN KEY (host_id, project_key, resource_id)
    REFERENCES resources(host_id, project_key, id) ON DELETE CASCADE
) STRICT;

CREATE TABLE owner_notices (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  notice TEXT NOT NULL,
  PRIMARY KEY (host_id, project_key, resource_id),
  FOREIGN KEY (host_id, project_key, resource_id)
    REFERENCES resources(host_id, project_key, id) ON DELETE CASCADE
) STRICT;

CREATE TABLE provider_failures (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  plugin_key TEXT NOT NULL,
  failures INTEGER NOT NULL,
  retry_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, plugin_key)
) STRICT;
`

/** Pins were listed newest first, so that is the order they start with. */
const HOMES_V8 = `
ALTER TABLE resources ADD COLUMN pin_position INTEGER;
ALTER TABLE resources ADD COLUMN pin_shelf TEXT;
UPDATE resources SET pin_position = (
  SELECT COUNT(*) FROM resources AS newer
  WHERE newer.host_id = resources.host_id AND newer.project_key = resources.project_key
    AND newer.pinned_at IS NOT NULL
    AND (newer.created_at, newer.id) > (resources.created_at, resources.id))
WHERE pinned_at IS NOT NULL;
CREATE INDEX resources_pinned ON resources(host_id, project_key, pin_position)
  WHERE pin_position IS NOT NULL;

CREATE TABLE homes (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  last_outcome TEXT,
  next_step TEXT,
  note_revision INTEGER NOT NULL DEFAULT 1,
  note_edited_at INTEGER,
  pins_revision INTEGER NOT NULL DEFAULT 1,
  layout_json TEXT,
  PRIMARY KEY (host_id, project_key)
) STRICT;
`

const STARTS_V9 = `
CREATE TABLE starts (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  target TEXT NOT NULL CHECK (target IN ('task', 'investigation', 'loop', 'workstream')),
  summary TEXT NOT NULL,
  place_name TEXT NOT NULL,
  subject TEXT NOT NULL,
  payload TEXT,
  digest TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN
    ('draft', 'sending', 'unknown', 'opened', 'applied', 'refused', 'canceled')),
  sent_at INTEGER,
  reference TEXT,
  worker TEXT CHECK (worker IN ('pending', 'started', 'not_started', 'stopped', 'unknown')),
  prompt TEXT CHECK (prompt IN ('sent', 'missed', 'unconfirmed')),
  reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, id),
  UNIQUE (host_id, project_key, digest)
) STRICT;
CREATE INDEX starts_newest ON starts(host_id, project_key, created_at DESC, id DESC);

CREATE TABLE start_resources (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  start_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  binding_revision INTEGER NOT NULL,
  listed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (host_id, project_key, start_id, resource_id),
  FOREIGN KEY (host_id, project_key, start_id)
    REFERENCES starts(host_id, project_key, id) ON DELETE CASCADE,
  FOREIGN KEY (host_id, project_key, resource_id)
    REFERENCES resources(host_id, project_key, id) ON DELETE CASCADE
) STRICT;
CREATE INDEX start_resources_of_resource
  ON start_resources(host_id, project_key, resource_id);
`

/** Step `n` upgrades version `n`. A released step never changes, because it has already run. */
const UPGRADES = [
  SCHEMA_V1,
  COLLECTIONS_V2,
  FILES_V3,
  SEARCH_V4,
  CAPTURES_V5,
  ASSOCIATIONS_V6,
  BINDINGS_V7,
  HOMES_V8,
  STARTS_V9,
  PRESETS_V10,
  INPUTS_V11,
  AGENT_POLICIES_V12,
  AGENT_SUGGESTION_ACCEPTED_V13
]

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

const EXPIRED = `state = 'kept' AND expires_at <= ?`

/** Looks first, so opening the store normally takes no write lock. */
function eraseExpiredInputs(db: DatabaseSync): void {
  const now = Date.now()
  if (db.prepare(`SELECT 1 FROM frozen_inputs WHERE ${EXPIRED} LIMIT 1`).get(now)) {
    db.prepare(`UPDATE frozen_inputs SET body = NULL, state = 'expired' WHERE ${EXPIRED}`).run(now)
  }
}

/**
 * Upgrades run in one transaction, so a failed one leaves the older data usable. There is no
 * downgrade: an older plugin refuses the newer file untouched, and works again once updated.
 */
export function openResourcesDb(profileDirectory: string): DatabaseSync {
  mkdirSync(profileDirectory, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(profileDirectory, 'project-resources.db'))
  try {
    // A start's prompt is deleted once it is settled, and must not stay readable in free pages.
    db.exec('PRAGMA busy_timeout = 2000; PRAGMA secure_delete = ON')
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
    // Overwrites freed pages, because clearing a copy's text would otherwise leave it in the file.
    db.exec('PRAGMA secure_delete = ON')
    eraseExpiredInputs(db)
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
