export const LOOP_SCHEMA_V1_SQL = `
CREATE TABLE loops (
  id TEXT PRIMARY KEY,
  worktree_id TEXT NOT NULL,
  workspace_kind TEXT NOT NULL CHECK (workspace_kind IN ('git', 'folder')),
  execution_host_id TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  agent TEXT NOT NULL,
  launch_overrides_json TEXT,
  preset TEXT NOT NULL CHECK (preset IN ('until-done', 'interval', 'queue')),
  config_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('running', 'needs-you', 'paused', 'completed', 'stopped')),
  pause_reason TEXT,
  pause_detail TEXT,
  tab_id TEXT,
  pane_key TEXT,
  pty_id TEXT,
  detached INTEGER NOT NULL DEFAULT 0 CHECK (detached IN (0, 1)),
  iterations_completed INTEGER NOT NULL DEFAULT 0,
  active_ms INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL,
  skipped_ticks INTEGER NOT NULL DEFAULT 0,
  next_iteration_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX loops_worktree ON loops (worktree_id, updated_at);

CREATE TABLE iterations (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  n INTEGER NOT NULL,
  attempt INTEGER NOT NULL,
  prompt_sent TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT,
  check_json TEXT,
  evaluator_json TEXT,
  diff_json TEXT,
  cost_usd REAL,
  markers_json TEXT,
  output_tail TEXT,
  tree_before TEXT,
  tree_after TEXT,
  protected_path_hits_json TEXT,
  checkpoint_commit TEXT,
  error TEXT,
  PRIMARY KEY (loop_id, n, attempt)
);

CREATE TABLE queue_items (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  body TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'in-flight', 'done')),
  PRIMARY KEY (loop_id, id)
);

CREATE TABLE steer_notes (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  consumed_by_iteration INTEGER,
  PRIMARY KEY (loop_id, id)
);
`
