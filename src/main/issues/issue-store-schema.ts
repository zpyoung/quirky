import { ISSUE_DEFAULT_STALE_DAYS } from '../../shared/issues/issue-types'

export const ISSUES_DATABASE_SCHEMA_VERSION = 3

const ISSUES_SCHEMA_V1_SQL = `
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO meta (key, value) VALUES ('revision', '0');

CREATE TABLE projects (
  project_key TEXT PRIMARY KEY,
  prefix TEXT NOT NULL UNIQUE,
  stale_days INTEGER NOT NULL DEFAULT ${ISSUE_DEFAULT_STALE_DAYS},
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

const ISSUES_SCHEMA_V2_SQL = `
UPDATE links
SET link_key = 'pr:github:' || json_extract(work_json, '$.url')
WHERE link_key LIKE 'pr:github:%'
  AND json_type(work_json, '$.url') = 'text';
`

const ISSUES_SCHEMA_V3_SQL = `
CREATE TABLE issue_attachments (
  id TEXT PRIMARY KEY,
  project_key TEXT NOT NULL,
  issue_uid TEXT REFERENCES issues(uid) ON DELETE CASCADE,
  uploader TEXT,
  name TEXT NOT NULL,
  byte_length INTEGER NOT NULL,
  received_length INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX issue_attachments_issue ON issue_attachments (issue_uid, updated_at);
CREATE INDEX issue_attachments_staged ON issue_attachments (updated_at) WHERE issue_uid IS NULL;

CREATE TABLE issue_attachment_chunks (
  attachment_id TEXT NOT NULL REFERENCES issue_attachments(id) ON DELETE CASCADE,
  byte_offset INTEGER NOT NULL,
  content BLOB NOT NULL,
  PRIMARY KEY (attachment_id, byte_offset)
);
`

export const ISSUES_DATABASE_MIGRATIONS: readonly string[] = [
  ISSUES_SCHEMA_V1_SQL,
  ISSUES_SCHEMA_V2_SQL,
  ISSUES_SCHEMA_V3_SQL
]
