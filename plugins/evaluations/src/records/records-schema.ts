/** Not in the shipped migrations yet, so only tests create these tables. */
export const RECORDS_SCHEMA = `
-- Never updated. Frozen plans, verdicts, objectives, artifacts, shortlists, deployments, frontiers.
CREATE TABLE evaluation_documents (
  project_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  digest TEXT NOT NULL,
  document_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, kind, digest)
) STRICT;

-- One row per experiment, proposal, search, deployment, route or analysis.
CREATE TABLE evaluation_states (
  project_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  state_id TEXT NOT NULL,
  document_digest TEXT,
  revision INTEGER NOT NULL,
  is_open INTEGER NOT NULL,
  state_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, kind, state_id)
) STRICT;
CREATE INDEX evaluation_states_open ON evaluation_states(project_key, is_open, updated_at);

-- One row per outside effect, written before it is sent.
CREATE TABLE evaluation_sends (
  project_key TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  state_kind TEXT NOT NULL,
  state_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('unknown', 'running', 'stopping', 'closed')),
  request_json TEXT NOT NULL,
  reference TEXT,
  reply_json TEXT,
  created_at INTEGER NOT NULL,
  due_at INTEGER NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_key, operation_id)
) STRICT;
CREATE INDEX evaluation_sends_due ON evaluation_sends(project_key, status, due_at);
CREATE INDEX evaluation_sends_by_state ON evaluation_sends(project_key, state_kind, state_id);
`
