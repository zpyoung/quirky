import type { DatabaseSync } from 'node:sqlite'
import { openDatabase, type DatabaseFormat } from '../store/index-db'

/**
 * Kept apart from the index, which may be dropped, rebuilt or evicted at any time. Losing this file
 * loses the approvals with the spans, so nothing can be imported or read until the owner is asked again.
 */
const OBSERVATION_FORMAT: DatabaseFormat = {
  file: 'code-observations.db',
  version: 2,
  tables: ['refusals', 'observations', 'streams', 'imports', 'approvals', 'meta'],
  schema: `
CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  project_key TEXT NOT NULL,
  workspace_id TEXT,
  binding TEXT,
  binding_digest TEXT,
  pipeline_attempt TEXT,
  state TEXT NOT NULL,
  asked INTEGER NOT NULL DEFAULT 0,
  keep_ms INTEGER NOT NULL,
  requested_at INTEGER NOT NULL,
  approved_at INTEGER,
  expires_at INTEGER NOT NULL,
  ended_because TEXT,
  revision INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE UNIQUE INDEX approvals_binding ON approvals(project_key, binding_digest)
  WHERE binding_digest IS NOT NULL;

CREATE TABLE imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  approval_id TEXT NOT NULL REFERENCES approvals(id) ON DELETE CASCADE,
  export_digest TEXT NOT NULL,
  imported_at INTEGER NOT NULL,
  via TEXT NOT NULL,
  caller TEXT NOT NULL,
  receipt TEXT NOT NULL,
  UNIQUE (approval_id, export_digest)
) STRICT;

CREATE TABLE streams (
  approval_id TEXT NOT NULL REFERENCES approvals(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  expected INTEGER,
  sampling REAL,
  conflicting INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (approval_id, id)
) STRICT, WITHOUT ROWID;

CREATE TABLE observations (
  approval_id TEXT NOT NULL REFERENCES approvals(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  stream TEXT NOT NULL,
  sequence INTEGER,
  parent TEXT,
  body TEXT NOT NULL,
  PRIMARY KEY (approval_id, id)
) STRICT, WITHOUT ROWID;
CREATE INDEX observations_sequence ON observations(approval_id, stream, sequence);

CREATE TABLE refusals (
  approval_id TEXT NOT NULL REFERENCES approvals(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY (approval_id, id, reason)
) STRICT, WITHOUT ROWID;

CREATE TABLE meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT, WITHOUT ROWID;
`
}

export function openObservationDb(profileDirectory: string): DatabaseSync {
  const db = openDatabase(profileDirectory, OBSERVATION_FORMAT)
  // An erased span or a withdrawn approval must not come back after a power cut.
  db.exec('PRAGMA synchronous = FULL')
  // A deletion that has to wait for another reader is reported as pending and tried again.
  db.exec('PRAGMA busy_timeout = 250')
  return db
}
