/**
 * Per-task agent policies and agent-suggestion drafts. A policy row never widens what
 * visibility already denies, and a draft is not a resource until a person accepts it.
 */
export const AGENT_POLICIES_V12 = `
CREATE TABLE agent_policy_defaults (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  policy TEXT NOT NULL CHECK (policy IN ('required', 'on-demand', 'reference', 'evidence', 'human-only')),
  version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key)
) STRICT;

CREATE TABLE agent_policy_overrides (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('resource', 'task', 'branch')),
  scope_id TEXT NOT NULL,
  policy TEXT NOT NULL CHECK (policy IN ('required', 'on-demand', 'reference', 'evidence', 'human-only')),
  fields_json TEXT,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, scope_kind, scope_id)
) STRICT;

CREATE TABLE agent_suggestions (
  id TEXT NOT NULL,
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'accepted', 'declined', 'expired', 'deleted')),
  payload_json TEXT NOT NULL,
  digest TEXT NOT NULL,
  coalesce_key TEXT NOT NULL,
  author_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT,
  result_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (host_id, project_key, id)
) STRICT;
CREATE INDEX agent_suggestions_newest ON agent_suggestions(host_id, project_key, created_at DESC, id DESC);
CREATE UNIQUE INDEX agent_suggestions_coalesce_open
  ON agent_suggestions(host_id, project_key, coalesce_key)
  WHERE state IN ('pending', 'declined');

CREATE TRIGGER agent_policy_resource_removed AFTER DELETE ON resources BEGIN
  DELETE FROM agent_policy_overrides
  WHERE host_id = OLD.host_id AND project_key = OLD.project_key
    AND scope_kind = 'resource' AND scope_id = OLD.id;
END;
`

/** Post-acceptance source revisions, captured by the acceptance edit itself. */
export const AGENT_SUGGESTION_ACCEPTED_V13 = `
ALTER TABLE agent_suggestions ADD COLUMN accepted_sources_json TEXT;
`
