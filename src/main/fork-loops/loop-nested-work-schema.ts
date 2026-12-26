/**
 * Work that a loop's agents started elsewhere: the pipeline scopes it runs in, and one row per
 * started agent. Costs are read from the ledger by `op_id` and never copied here.
 */
export const LOOP_NESTED_WORK_SCHEMA_SQL = `
CREATE TABLE loop_nested_leases (
  project_key TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  lease_id TEXT,
  loop_id TEXT NOT NULL REFERENCES loops(id),
  n INTEGER,
  attempt INTEGER,
  race_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, operation_id)
);
CREATE UNIQUE INDEX loop_nested_leases_lease
  ON loop_nested_leases (project_key, lease_id) WHERE lease_id IS NOT NULL;
CREATE TABLE loop_nested_sessions (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  op_id TEXT NOT NULL,
  n INTEGER,
  attempt INTEGER,
  race_id TEXT,
  origin_json TEXT NOT NULL,
  address_json TEXT,
  agent TEXT NOT NULL,
  model TEXT,
  last_seen TEXT NOT NULL CHECK (last_seen IN
    ('starting', 'working', 'waiting', 'idle', 'exited', 'unknown')),
  final_micros INTEGER,
  final_seen_at INTEGER,
  stop TEXT CHECK (stop IN ('requested', 'proven', 'unproven')),
  closed_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (loop_id, op_id)
);
CREATE INDEX loop_nested_sessions_open ON loop_nested_sessions (loop_id) WHERE closed_at IS NULL;
`
