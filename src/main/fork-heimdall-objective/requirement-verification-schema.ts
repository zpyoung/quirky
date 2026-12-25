export const REQUIREMENT_VERIFICATION_SCHEMA_SQL = `
CREATE TABLE requirement_verification_run (
  attempt_fingerprint TEXT PRIMARY KEY,
  watcher_id TEXT NOT NULL,
  request_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('requested', 'recorded', 'rejected')),
  dispatch_id TEXT,
  detail TEXT,
  requested_at_ms INTEGER NOT NULL,
  completed_at_ms INTEGER
);
CREATE INDEX objective_requirement_verification_run_watcher
  ON requirement_verification_run (watcher_id);
CREATE TABLE requirement_verdict (
  attempt_fingerprint TEXT NOT NULL REFERENCES requirement_verification_run(attempt_fingerprint),
  requirement_id TEXT NOT NULL,
  watcher_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  observed_at_ms INTEGER NOT NULL,
  PRIMARY KEY (attempt_fingerprint, requirement_id)
);
CREATE INDEX objective_requirement_verdict_watcher
  ON requirement_verdict (watcher_id, observed_at_ms);
CREATE TABLE requirement_verification_state (
  watcher_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL
);
CREATE TABLE requirement_repair (
  plan_revision_id TEXT NOT NULL,
  repair_ordinal INTEGER NOT NULL,
  requirement_id TEXT NOT NULL,
  requirement_digest TEXT NOT NULL,
  watcher_id TEXT NOT NULL,
  authority TEXT NOT NULL CHECK (authority IN ('allowance', 'approval', 'owner')),
  finding_json TEXT NOT NULL,
  claimed_at_ms INTEGER NOT NULL,
  applied_json TEXT,
  PRIMARY KEY (plan_revision_id, repair_ordinal, requirement_id)
);
CREATE INDEX objective_requirement_repair_watcher ON requirement_repair (watcher_id);
`
