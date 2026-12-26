/**
 * The agent plan of a loop, every session and change it made, and what its critic found. The plan
 * and its part of a decision have their own columns, because older builds parse the others strictly.
 */
export const LOOP_AGENT_PLAN_SCHEMA_SQL = `
ALTER TABLE loops ADD COLUMN agent_plan_json TEXT;
ALTER TABLE loops ADD COLUMN critic_reviewed_through INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loops ADD COLUMN failed_starts_cleared_through INTEGER NOT NULL DEFAULT 0;
ALTER TABLE iterations ADD COLUMN agent_session INTEGER;
ALTER TABLE objective_decisions ADD COLUMN agent_gate_json TEXT;

CREATE TABLE loop_agent_sessions (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  seq INTEGER NOT NULL,
  member TEXT NOT NULL,
  binding_json TEXT NOT NULL,
  tab_id TEXT,
  pane_key TEXT,
  pty_id TEXT,
  state TEXT NOT NULL CHECK (state IN
    ('starting', 'active', 'releasing', 'released', 'failed', 'lost')),
  detail TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  PRIMARY KEY (loop_id, seq)
);
CREATE UNIQUE INDEX loop_agent_sessions_working ON loop_agent_sessions (loop_id)
  WHERE state IN ('active', 'releasing');

CREATE TABLE loop_agent_changes (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  seq INTEGER NOT NULL,
  step TEXT NOT NULL CHECK (step IN ('reset', 'new-approach', 'rotate')),
  from_session INTEGER NOT NULL,
  to_member TEXT NOT NULL,
  to_session INTEGER,
  trigger_json TEXT NOT NULL,
  skipped_json TEXT NOT NULL,
  scope TEXT NOT NULL,
  claim TEXT,
  objective_revision INTEGER NOT NULL,
  config_revision INTEGER NOT NULL,
  restore_epoch INTEGER NOT NULL,
  after_n INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN
    ('launching', 'launched', 'releasing', 'blocked', 'done', 'failed', 'abandoned', 'skipped')),
  confirmed_by_person INTEGER NOT NULL DEFAULT 0,
  detail TEXT,
  at INTEGER NOT NULL,
  ended_at INTEGER,
  PRIMARY KEY (loop_id, seq)
);
CREATE UNIQUE INDEX loop_agent_changes_open ON loop_agent_changes (loop_id)
  WHERE state IN ('launching', 'launched', 'releasing', 'blocked');

CREATE TABLE loop_critic_reviews (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  seq INTEGER NOT NULL,
  scope TEXT NOT NULL,
  objective_revision INTEGER NOT NULL,
  input TEXT,
  subject TEXT,
  n INTEGER NOT NULL,
  attempt INTEGER NOT NULL,
  critic_json TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('clear', 'objected', 'unknown')),
  detail_json TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (loop_id, seq)
);

CREATE TABLE loop_findings (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  id TEXT NOT NULL,
  scope TEXT NOT NULL,
  objective_revision INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'fixed', 'dismissed')),
  finding_json TEXT NOT NULL,
  PRIMARY KEY (loop_id, id)
);
`
