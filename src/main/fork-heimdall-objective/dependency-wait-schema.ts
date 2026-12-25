export const DEPENDENCY_WAIT_SCHEMA_SQL = `
CREATE TABLE dependency_wait (
  operation_id TEXT PRIMARY KEY,
  watcher_id TEXT NOT NULL,
  revision_id TEXT NOT NULL REFERENCES plan_revision(id),
  task_key TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal > 0),
  provider_task_key TEXT NOT NULL,
  dispatch_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'blocked', 'woken', 'resumed', 'cancelled')),
  reason TEXT,
  payload_json TEXT NOT NULL,
  worker_stopped_at_ms INTEGER,
  accepted_json TEXT NOT NULL DEFAULT '[]',
  created_at_ms INTEGER NOT NULL,
  settled_at_ms INTEGER,
  resume_fingerprint TEXT,
  UNIQUE (watcher_id, dispatch_id),
  UNIQUE (revision_id, task_key, ordinal)
);
CREATE UNIQUE INDEX objective_dependency_wait_open
  ON dependency_wait (revision_id, task_key) WHERE state IN ('waiting', 'blocked', 'woken');
CREATE INDEX objective_dependency_wait_watcher
  ON dependency_wait (watcher_id, created_at_ms);
`
