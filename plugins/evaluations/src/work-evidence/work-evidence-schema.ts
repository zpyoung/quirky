/** Traces are apart from their records, so erasing or expiring one leaves the attempt it was of. */
export const WORK_EVIDENCE_SCHEMA = `
CREATE TABLE work_imports (
  project_key TEXT PRIMARY KEY,
  following INTEGER NOT NULL DEFAULT 0,
  -- 'unchecked' until the host has heard what is still held here, also when that is nothing.
  state TEXT NOT NULL DEFAULT 'unchecked',
  checked_at INTEGER,
  completed_at INTEGER,
  withheld INTEGER NOT NULL DEFAULT 0,
  removed INTEGER NOT NULL DEFAULT 0,
  unreadable INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE work_records (
  project_key TEXT NOT NULL,
  record_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('chat', 'benchmark')),
  revision TEXT NOT NULL,
  record_json TEXT NOT NULL,
  conflicts INTEGER NOT NULL DEFAULT 0,
  imported_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, record_id)
) STRICT;
CREATE TABLE work_traces (
  project_key TEXT NOT NULL,
  record_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  collection TEXT,
  retain_until INTEGER,
  trace_json TEXT,
  gone TEXT CHECK (gone IN ('erased', 'expired')),
  PRIMARY KEY (project_key, record_id, attempt_id)
) STRICT;
CREATE INDEX work_traces_by_collection ON work_traces(project_key, collection);
CREATE INDEX work_traces_by_age ON work_traces(retain_until);
-- A comparison can be deleted. What its reviewers did in their folders is still not real work.
ALTER TABLE dataset_workspaces ADD COLUMN host_workspace_id TEXT;
UPDATE dataset_workspaces SET host_workspace_id = (
  SELECT host_workspace_id FROM reviewer_reviews
  WHERE reviewer_reviews.project_key = dataset_workspaces.project_key
    AND reviewer_reviews.workspace_id = dataset_workspaces.workspace_id
    AND host_workspace_id IS NOT NULL
);
`
