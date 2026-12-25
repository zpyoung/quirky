/** Race settings stay out of `config_json`, because older builds parse it strictly. */
export const LOOP_RACE_SCHEMA_SQL = `
ALTER TABLE loops ADD COLUMN race_json TEXT;
`

/** Costs are read from the ledger by `op_id` and never copied here. */
export const LOOP_RACE_RECORDS_SCHEMA_SQL = `
CREATE TABLE loop_races (
  id TEXT PRIMARY KEY,
  loop_id TEXT NOT NULL REFERENCES loops(id),
  revision INTEGER NOT NULL,
  state TEXT NOT NULL,
  reason TEXT,
  purpose TEXT NOT NULL,
  source TEXT NOT NULL,
  compare_with TEXT,
  config_json TEXT NOT NULL,
  wave INTEGER NOT NULL,
  start_json TEXT,
  start_measured_json TEXT,
  report_json TEXT,
  selected INTEGER,
  restores_before INTEGER,
  created_at INTEGER NOT NULL,
  deadline_at INTEGER,
  ended_at INTEGER
);
CREATE UNIQUE INDEX loop_races_open ON loop_races(loop_id)
  WHERE state IN ('requested', 'calibrating', 'running', 'checking', 'selected', 'applying',
    'needs-choice', 'conflict', 'interrupted');
CREATE TABLE loop_race_workers (
  race_id TEXT NOT NULL REFERENCES loop_races(id),
  lane INTEGER NOT NULL,
  wave INTEGER NOT NULL,
  op_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL,
  reason TEXT,
  asked_json TEXT NOT NULL,
  ran_json TEXT,
  parent_seq INTEGER,
  candidate_seq INTEGER,
  contents_json TEXT,
  duplicate_of INTEGER,
  measured_json TEXT,
  diff_json TEXT,
  started_at INTEGER,
  ended_at INTEGER,
  active_ms INTEGER,
  PRIMARY KEY (race_id, lane)
);
CREATE TABLE loop_race_workspaces (
  marker TEXT PRIMARY KEY,
  race_id TEXT NOT NULL REFERENCES loop_races(id),
  use TEXT NOT NULL,
  lane INTEGER,
  commit_id TEXT NOT NULL,
  worktree_id TEXT,
  path TEXT,
  state TEXT NOT NULL,
  kept_reason TEXT
);
CREATE INDEX loop_race_workspaces_race ON loop_race_workspaces(race_id);
`
