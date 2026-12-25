/**
 * Holds what adaptive loops add on top of an objective: a budget ledger, attempts, rubric
 * calls, owner decisions, and the results a person compared and chose. `budget_json` stays out of
 * `config_json`, `budget_gate_json` out of `basis_json`, and rubrics and trade-offs in
 * `full_adaptive_json` out of `adaptive_json`, because older builds parse all three strictly.
 * Nothing references `iterations`, because pruning deletes those rows.
 */
export const LOOP_ADAPTIVE_SCHEMA_SQL = `
ALTER TABLE loops ADD COLUMN budget_json TEXT;
ALTER TABLE loops ADD COLUMN external_wait_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loops ADD COLUMN config_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loops ADD COLUMN action_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loops ADD COLUMN pause_requested INTEGER NOT NULL DEFAULT 0;
ALTER TABLE objective_revisions ADD COLUMN full_adaptive_json TEXT;
ALTER TABLE objective_decisions ADD COLUMN budget_gate_json TEXT;
ALTER TABLE checkpoints ADD COLUMN measures_json TEXT;

CREATE TABLE loop_budget_allowances (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  allowance_id TEXT NOT NULL,
  allowance_json TEXT NOT NULL,
  PRIMARY KEY (loop_id, allowance_id)
);

CREATE TABLE loop_budget_operations (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  op_id TEXT NOT NULL,
  n INTEGER,
  attempt INTEGER,
  state TEXT NOT NULL,
  record_json TEXT NOT NULL,
  rule_id TEXT,
  explanation TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (loop_id, op_id)
);
CREATE INDEX loop_budget_operations_state ON loop_budget_operations (loop_id, state);

CREATE TABLE loop_budget_sources (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  source_key TEXT NOT NULL,
  source_json TEXT NOT NULL,
  PRIMARY KEY (loop_id, source_key)
);

CREATE TABLE loop_budget_events (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  seq INTEGER NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('granted', 'refused')),
  by_kind TEXT NOT NULL,
  grant_json TEXT,
  detail TEXT NOT NULL,
  PRIMARY KEY (loop_id, seq)
);

CREATE TABLE loop_attempts (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  n INTEGER NOT NULL,
  attempt INTEGER NOT NULL,
  disposition TEXT NOT NULL,
  attempt_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (loop_id, n, attempt)
);

CREATE TABLE loop_rubric_calls (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  id TEXT NOT NULL,
  judgment_id TEXT NOT NULL,
  signal_id TEXT NOT NULL,
  n INTEGER,
  attempt INTEGER,
  binding TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('absolute', 'pairwise-forward', 'pairwise-reversed')),
  state TEXT NOT NULL CHECK (state IN ('started', 'settled')),
  request_json TEXT NOT NULL,
  answers_json TEXT,
  usage_json TEXT,
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  PRIMARY KEY (loop_id, id)
);
CREATE INDEX loop_rubric_calls_binding ON loop_rubric_calls (loop_id, signal_id, binding);

CREATE TABLE loop_rubric_judgments (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  id TEXT NOT NULL,
  signal_id TEXT NOT NULL,
  n INTEGER,
  attempt INTEGER,
  binding TEXT NOT NULL,
  judgment_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (loop_id, id)
);

CREATE TABLE loop_owner_decisions (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN
    ('pending', 'approved', 'declined', 'superseded', 'applied', 'failed', 'unknown')),
  request_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  answered_by TEXT,
  restore_json TEXT,
  restores_before INTEGER,
  PRIMARY KEY (loop_id, id)
);
CREATE UNIQUE INDEX loop_owner_decisions_open ON loop_owner_decisions (loop_id)
  WHERE state IN ('pending', 'approved');

CREATE TABLE loop_checkpoint_choices (
  loop_id TEXT NOT NULL PRIMARY KEY REFERENCES loops(id),
  checkpoint_seq INTEGER NOT NULL,
  at INTEGER NOT NULL,
  by_kind TEXT NOT NULL
);
`
