export const WORKSTREAMS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workstreams (
  id TEXT PRIMARY KEY,
  project_key TEXT NOT NULL,
  slug TEXT NOT NULL,
  status TEXT NOT NULL,
  restricted INTEGER NOT NULL,
  lifecycle_epoch INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  membership_revision INTEGER NOT NULL,
  doc_text TEXT NOT NULL DEFAULT '',
  search_text TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ws_project_status ON workstreams(project_key, status, restricted);
CREATE TABLE IF NOT EXISTS active_workspace_claims (
  workspace_id TEXT PRIMARY KEY,
  workstream_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  claimed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS scope_leases (
  lease_id TEXT PRIMARY KEY,
  scope_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  consumer_plugin_key TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  data_json TEXT NOT NULL,
  released_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_leases_scope ON scope_leases(scope_id, released_at);
CREATE TABLE IF NOT EXISTS scope_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  project_key TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  data_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scope_events_project ON scope_events(project_key, seq);
CREATE TABLE IF NOT EXISTS operation_receipts (
  project_key TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, operation_id)
);
CREATE TABLE IF NOT EXISTS workflow_origins (
  project_key TEXT NOT NULL,
  step_key TEXT PRIMARY KEY,
  attempt INTEGER NOT NULL,
  state TEXT NOT NULL,
  resource_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS close_previews (
  preview_id TEXT PRIMARY KEY,
  workstream_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  data_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY,
  project_key TEXT NOT NULL,
  workstream_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`

export type OperationReceipt = {
  projectKey: string
  operationId: string
  kind: string
  result: unknown
  createdAt: number
}

export type ScopeEventDraft =
  | {
      eventId: string
      scopeId: string
      lifecycleEpoch: number
      membershipRevision: number
      at: string
      kind: 'scope.closed'
      reason: string
    }
  | {
      eventId: string
      scopeId: string
      lifecycleEpoch: number
      membershipRevision: number
      at: string
      kind: 'scope.reopened'
    }
  | {
      eventId: string
      scopeId: string
      lifecycleEpoch: number
      membershipRevision: number
      at: string
      kind: 'scope.member.changed'
      memberKey: string
    }
  | {
      eventId: string
      scopeId: string
      lifecycleEpoch: number
      membershipRevision: number
      at: string
      kind: 'scope.member.removed'
      memberKey: string
      workspaceId: string
    }
  | {
      eventId: string
      scopeId: string
      lifecycleEpoch: number
      membershipRevision: number
      at: string
      kind: 'scope.decision.settled'
      decisionId: string
      correlationId: string
      optionId: string | null
      text: string | null
      settledBy: 'owner' | 'paired-device' | 'liaison' | 'system'
      actor: string | null
    }
  | {
      eventId: string
      scopeId: string
      lifecycleEpoch: number
      membershipRevision: number
      at: string
      kind: 'scope.worker.ended'
      sessionId: string
      memberKey: string | null
      outcome: 'completed' | 'failed' | 'cancelled' | 'crashed' | 'timeout'
      summary: string | null
    }

export type WorkflowOriginRecord = {
  projectKey: string
  stepKey: string
  attempt: number
  state: 'incomplete' | 'live' | 'ended'
  resource:
    | { kind: 'workstream'; workstreamId: string; label: string }
    | { kind: 'todo'; workstreamId: string; todoId: string; label: string }
  updatedAt: number
}
