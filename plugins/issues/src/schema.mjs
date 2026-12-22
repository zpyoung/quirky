export const domainSchema = `
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO meta (key, value) VALUES ('revision', '0');

CREATE TABLE projects (
  project_key TEXT PRIMARY KEY,
  prefix TEXT NOT NULL UNIQUE,
  stale_days INTEGER NOT NULL DEFAULT 90,
  triage_seen_at INTEGER,
  next_issue_seq INTEGER NOT NULL DEFAULT 1,
  next_decision_seq INTEGER NOT NULL DEFAULT 1,
  source_repo_ids_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE project_key_aliases (
  old_key TEXT PRIMARY KEY,
  project_key TEXT NOT NULL
);

CREATE TABLE issues (
  uid TEXT PRIMARY KEY,
  project_key TEXT NOT NULL,
  number INTEGER NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  cancel_reason TEXT,
  priority TEXT NOT NULL,
  location_json TEXT,
  filed_by_json TEXT NOT NULL,
  worked_by_json TEXT,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_touched_at INTEGER NOT NULL,
  last_external_touch_at INTEGER,
  status_changed_at INTEGER,
  automation_depth INTEGER NOT NULL DEFAULT 0,
  automation_origin_run_id TEXT,
  automation_origin_step_id TEXT,
  UNIQUE (project_key, number)
);
CREATE INDEX issues_project_status ON issues (project_key, status);

CREATE TABLE labels (
  project_key TEXT NOT NULL,
  name_lower TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  PRIMARY KEY (project_key, name_lower)
);

CREATE TABLE issue_labels (
  issue_uid TEXT NOT NULL,
  name_lower TEXT NOT NULL,
  PRIMARY KEY (issue_uid, name_lower)
);

CREATE TABLE relations (
  from_uid TEXT NOT NULL,
  kind TEXT NOT NULL,
  to_uid TEXT NOT NULL,
  UNIQUE (from_uid, kind, to_uid)
);
CREATE INDEX relations_to ON relations (to_uid);

CREATE TABLE links (
  issue_uid TEXT NOT NULL,
  link_key TEXT NOT NULL,
  work_json TEXT NOT NULL,
  UNIQUE (issue_uid, link_key)
);

CREATE TABLE aliases (
  project_key TEXT NOT NULL,
  alias TEXT NOT NULL,
  subject_uid TEXT NOT NULL,
  PRIMARY KEY (project_key, alias)
);
CREATE INDEX aliases_subject ON aliases (subject_uid);

CREATE TABLE activity (
  id TEXT PRIMARY KEY,
  subject_uid TEXT NOT NULL,
  at INTEGER NOT NULL,
  actor_json TEXT NOT NULL,
  type TEXT NOT NULL,
  body TEXT,
  from_json TEXT,
  to_json TEXT
);
CREATE INDEX activity_subject ON activity (subject_uid);

CREATE TABLE decisions (
  uid TEXT PRIMARY KEY,
  project_key TEXT NOT NULL,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  superseded_by_uid TEXT,
  context TEXT NOT NULL DEFAULT '',
  decision TEXT NOT NULL DEFAULT '',
  consequences TEXT NOT NULL DEFAULT '',
  related_issue_uids_json TEXT NOT NULL DEFAULT '[]',
  filed_by_json TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (project_key, number)
);

CREATE TABLE saved_views (
  id TEXT PRIMARY KEY,
  project_key TEXT NOT NULL,
  name TEXT NOT NULL,
  filter_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE ledger_conversions (
  ledger_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  subject_uid TEXT NOT NULL,
  PRIMARY KEY (ledger_id, entry_id)
);
`

export const workflowSchema = `
CREATE TABLE workflows (
  uid TEXT PRIMARY KEY,
  project_key TEXT NOT NULL,
  slug TEXT NOT NULL,
  position INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  paused_reason TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  live_rev INTEGER,
  armed_at INTEGER,
  archived_at INTEGER,
  file_state TEXT NOT NULL DEFAULT 'ok',
  file_problems_json TEXT,
  materialized_hash TEXT,
  archived_after_uid TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (project_key, slug)
);

CREATE TABLE workflow_revisions (
  workflow_uid TEXT NOT NULL,
  rev INTEGER NOT NULL,
  status TEXT NOT NULL,
  yaml TEXT NOT NULL,
  definition_json TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source TEXT NOT NULL,
  author_json TEXT NOT NULL,
  proposes_enable INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by_json TEXT,
  PRIMARY KEY (workflow_uid, rev)
);

CREATE TABLE workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_uid TEXT NOT NULL,
  workflow_rev INTEGER NOT NULL,
  project_key TEXT NOT NULL,
  issue_uid TEXT NOT NULL,
  origin TEXT NOT NULL,
  claiming INTEGER NOT NULL,
  state TEXT NOT NULL,
  state_reason TEXT,
  failure_json TEXT,
  cursor_step_id TEXT,
  preapproved_step_id TEXT,
  preapproved_plan_json TEXT,
  started_by_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE UNIQUE INDEX workflow_runs_one_automatic
  ON workflow_runs (workflow_uid, issue_uid) WHERE origin = 'automatic';
CREATE UNIQUE INDEX workflow_runs_one_claim
  ON workflow_runs (issue_uid)
  WHERE claiming = 1 AND state IN ('held', 'advancing', 'pending', 'queued', 'launching', 'active', 'waiting');
CREATE INDEX workflow_runs_project_state ON workflow_runs (project_key, state);
CREATE INDEX workflow_runs_issue ON workflow_runs (issue_uid);

CREATE TABLE workflow_run_holds (
  run_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, reason)
);

CREATE TABLE workflow_offers (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  workflow_rev INTEGER NOT NULL,
  plan_json TEXT,
  plan_hash TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by_json TEXT
);
CREATE UNIQUE INDEX workflow_offers_one_open ON workflow_offers (run_id, step_id) WHERE status = 'open';

CREATE TABLE issue_work_reservations (
  issue_uid TEXT PRIMARY KEY,
  holder TEXT NOT NULL,
  holder_ref TEXT NOT NULL,
  actor_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);

CREATE TABLE workflow_steps (
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL,
  output TEXT,
  output_reason TEXT,
  attempt INTEGER NOT NULL DEFAULT 1,
  plan_json TEXT,
  offer_id TEXT,
  needs_attention TEXT,
  approved_by_json TEXT,
  approved_at INTEGER,
  queued_at INTEGER,
  launch_intent_json TEXT,
  resource_json TEXT,
  result_json TEXT,
  detached INTEGER NOT NULL DEFAULT 0,
  wait_until INTEGER,
  entered_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ended_at INTEGER,
  PRIMARY KEY (run_id, step_id)
);
CREATE INDEX workflow_steps_state ON workflow_steps (state);

CREATE TABLE workflow_step_attempts (
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  outcome TEXT,
  reason TEXT,
  resource_json TEXT,
  PRIMARY KEY (run_id, step_id, attempt)
);

CREATE TABLE workflow_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_key TEXT NOT NULL,
  issue_uid TEXT,
  run_id TEXT,
  workflow_uid TEXT,
  step_id TEXT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  actor_json TEXT NOT NULL,
  summary TEXT NOT NULL,
  data_json TEXT
);
CREATE INDEX workflow_events_issue ON workflow_events (issue_uid);
CREATE INDEX workflow_events_run ON workflow_events (run_id);
CREATE INDEX workflow_events_workflow ON workflow_events (workflow_uid);

CREATE TABLE workflow_branch_guards (
  run_id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL,
  branch TEXT NOT NULL,
  head_commit TEXT,
  base_ref TEXT,
  review_provider TEXT,
  review_repo TEXT,
  review_number INTEGER,
  status TEXT NOT NULL,
  status_reason TEXT,
  checked_at INTEGER
);

CREATE TABLE workflow_time_crossings (
  workflow_uid TEXT NOT NULL,
  issue_uid TEXT NOT NULL,
  condition TEXT NOT NULL,
  basis_at INTEGER NOT NULL,
  consumed_at INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  PRIMARY KEY (workflow_uid, issue_uid, condition, basis_at)
);

CREATE TABLE workflow_pipeline_snapshots (
  pipeline_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  definition_json TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (pipeline_id, rev),
  UNIQUE (pipeline_id, content_hash)
);

CREATE TABLE workflow_change_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_uid TEXT NOT NULL,
  project_key TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT NOT NULL,
  origin_json TEXT NOT NULL,
  effective_json TEXT NOT NULL,
  at INTEGER NOT NULL
);

INSERT INTO meta (key, value) VALUES ('workflows.paused', '0');
INSERT INTO meta (key, value) VALUES ('workflows.host_max_active', '4');
`

// Host-bound state created after import. Kept out of the schemas a sealed import is compared against.
export const hostWorkSchema = `
CREATE TABLE agent_starts (
  project_key TEXT NOT NULL, operation TEXT NOT NULL, digest TEXT NOT NULL,
  issue_uid TEXT NOT NULL, request TEXT NOT NULL, status TEXT NOT NULL, attempt INTEGER NOT NULL,
  reservation TEXT, agent TEXT, workspace_id TEXT, host_id TEXT, branch TEXT,
  session_id TEXT, session_ended INTEGER NOT NULL DEFAULT 0, prompt_missed INTEGER NOT NULL DEFAULT 0, checked_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, operation)
) STRICT;
CREATE INDEX agent_starts_issue ON agent_starts (issue_uid);

CREATE TABLE owner_requests (
  project_key TEXT NOT NULL, correlation TEXT NOT NULL, subject TEXT NOT NULL,
  answered INTEGER NOT NULL DEFAULT 0, submitted_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, correlation)
) STRICT;

CREATE TABLE owner_request_cursors (project_key TEXT PRIMARY KEY, cursor TEXT) STRICT;
`
