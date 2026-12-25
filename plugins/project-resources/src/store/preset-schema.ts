/**
 * A slot is the one tab, shell or agent that a step stands for in one workspace. Every run reads it,
 * so none of them asks again for what an earlier one already asked for. It outlives its preset,
 * because an agent whose answer was lost can still turn up. A step names its resource without a
 * foreign key: a deleted resource has to show as missing.
 */
export const PRESETS_V10 = `
CREATE TABLE presets (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  definition TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, id)
) STRICT;

CREATE TABLE preset_slots (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  preset_id TEXT NOT NULL,
  workspace_key TEXT NOT NULL,
  step_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('sending', 'unknown', 'held')),
  operation_id TEXT,
  start_id TEXT,
  binding_revision INTEGER,
  sent_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, preset_id, workspace_key, step_id),
  CHECK ((operation_id IS NULL) <> (start_id IS NULL))
) STRICT;

CREATE TABLE preset_runs (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  preset_id TEXT NOT NULL,
  preset_revision INTEGER NOT NULL,
  definition TEXT NOT NULL,
  workspace_key TEXT NOT NULL,
  workspace_name TEXT NOT NULL,
  digest TEXT NOT NULL,
  withdrawals INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, id),
  FOREIGN KEY (host_id, project_key, preset_id)
    REFERENCES presets(host_id, project_key, id) ON DELETE CASCADE
) STRICT;
CREATE INDEX preset_runs_of_workspace
  ON preset_runs(host_id, project_key, preset_id, workspace_key, created_at);

CREATE TABLE preset_run_steps (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'sending', 'unknown', 'reused', 'opened',
    'shown', 'skipped', 'missing', 'failed', 'review', 'started', 'closed')),
  reason TEXT,
  binding_revision INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, run_id, step_id),
  FOREIGN KEY (host_id, project_key, run_id)
    REFERENCES preset_runs(host_id, project_key, id) ON DELETE CASCADE
) STRICT;

ALTER TABLE starts ADD COLUMN preset_run_id TEXT;
ALTER TABLE starts ADD COLUMN preset_step_id TEXT;
`
