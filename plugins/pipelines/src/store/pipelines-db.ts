import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { settleRunCosts } from './run-cost-positions'
import {
  RUN_LIVE_EPOCH,
  RUN_LIVE_SCHEMA_SQL,
  takeRunLiveChanges,
  type RunLiveChange
} from './run-live-positions'

export { sha256Hex } from './sha256-hex'

export const PIPELINES_DB_VERSION = 1

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS settings (
  project_key TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, key)
) STRICT;

CREATE TABLE IF NOT EXISTS definitions (
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  default_for_json TEXT NOT NULL,
  raw_yaml TEXT NOT NULL,
  file_sha256 TEXT NOT NULL,
  valid INTEGER NOT NULL,
  issues_json TEXT NOT NULL,
  archived_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, id)
) STRICT;

CREATE TABLE IF NOT EXISTS definition_revisions (
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL,
  raw_yaml TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, id, revision)
) STRICT;

CREATE TABLE IF NOT EXISTS runs (
  project_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  pipeline_id TEXT NOT NULL,
  pipeline_name TEXT NOT NULL,
  definition_revision INTEGER NOT NULL,
  definition_digest TEXT NOT NULL,
  definition_json TEXT NOT NULL,
  one_off INTEGER NOT NULL,
  one_off_json TEXT,
  status TEXT NOT NULL,
  current_stage_id TEXT,
  revision INTEGER NOT NULL,
  scope_epoch INTEGER NOT NULL,
  membership_revision INTEGER NOT NULL,
  lease_json TEXT,
  state_json TEXT NOT NULL,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT,
  archived_at TEXT,
  PRIMARY KEY (project_key, run_id)
) STRICT;
CREATE INDEX IF NOT EXISTS runs_by_scope ON runs(project_key, scope_id, status);
CREATE INDEX IF NOT EXISTS runs_by_updated ON runs(project_key, updated_at DESC, run_id);

CREATE TABLE IF NOT EXISTS run_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_key TEXT NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  run_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  status TEXT NOT NULL,
  at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS run_events_project ON run_events(project_key, seq);

CREATE TABLE IF NOT EXISTS run_history_stages (
  project_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  stage_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  round INTEGER NOT NULL,
  opened_at TEXT,
  finished_at TEXT,
  gates_json TEXT NOT NULL,
  checks_json TEXT NOT NULL,
  sessions_json TEXT NOT NULL,
  decisions_json TEXT NOT NULL,
  PRIMARY KEY (project_key, run_id, stage_id)
) STRICT;

-- run_id and stage_id are unused; they stay so an older plugin version can still write here.
CREATE TABLE IF NOT EXISTS usage_samples (
  project_key TEXT NOT NULL,
  sample_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  run_id TEXT,
  stage_id TEXT,
  agent TEXT,
  model TEXT,
  revision INTEGER NOT NULL,
  captured_at INTEGER NOT NULL,
  micros TEXT,
  currency TEXT,
  quality TEXT NOT NULL,
  PRIMARY KEY (project_key, sample_id)
) STRICT;
CREATE INDEX IF NOT EXISTS usage_by_session ON usage_samples(project_key, session_id, captured_at);
CREATE INDEX IF NOT EXISTS usage_by_run ON usage_samples(project_key, run_id, stage_id);

CREATE TABLE IF NOT EXISTS effect_receipts (
  project_key TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  result_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, operation_id, kind)
) STRICT;

CREATE TABLE IF NOT EXISTS outbox (
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, id)
) STRICT;
CREATE INDEX IF NOT EXISTS outbox_pending ON outbox(project_key, status, created_at);

-- Replay tables. The schema version stays 1, so an older plugin version can still open the file.
CREATE TABLE IF NOT EXISTS run_snapshots (
  project_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  body_json TEXT NOT NULL,
  PRIMARY KEY (project_key, run_id)
) STRICT;

CREATE TABLE IF NOT EXISTS run_evidence (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  key TEXT NOT NULL,
  stage_id TEXT NOT NULL,
  record TEXT NOT NULL,
  digest TEXT NOT NULL,
  body_json TEXT NOT NULL,
  UNIQUE (project_key, run_id, key)
) STRICT;
CREATE INDEX IF NOT EXISTS run_evidence_order ON run_evidence(project_key, run_id, seq);

CREATE TABLE IF NOT EXISTS run_artifacts (
  project_key TEXT NOT NULL,
  artifact_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  audience TEXT NOT NULL,
  state TEXT NOT NULL,
  reason TEXT,
  digest TEXT,
  bytes INTEGER,
  redacted INTEGER,
  body TEXT,
  source_json TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, artifact_id)
) STRICT;
CREATE INDEX IF NOT EXISTS run_artifacts_run ON run_artifacts(project_key, run_id);
CREATE INDEX IF NOT EXISTS run_artifacts_state ON run_artifacts(state, expires_at);
`

export class PipelinesDb {
  readonly db: DatabaseSync
  readonly profileDir: string
  private readonly checkFence?: () => void
  private readonly onRunChanges?: (changes: RunLiveChange[]) => void

  constructor(
    profileDir: string,
    options?: {
      inMemory?: boolean
      checkFence?: () => void
      /** Runs after each commit that changed what a live run shows. */
      onRunChanges?: (changes: RunLiveChange[]) => void
    }
  ) {
    this.profileDir = profileDir
    this.checkFence = options?.checkFence
    this.onRunChanges = options?.onRunChanges
    if (!options?.inMemory) {
      mkdirSync(profileDir, { recursive: true, mode: 0o700 })
    }
    const dbPath = options?.inMemory ? ':memory:' : join(profileDir, 'pipelines.db')
    this.db = new DatabaseSync(dbPath)
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA busy_timeout = 2000;')
    this.db.exec('PRAGMA foreign_keys = ON;')
    this.db.exec('PRAGMA secure_delete = ON;')
    const versionRow = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
    if (versionRow.user_version > PIPELINES_DB_VERSION) {
      this.db.close()
      throw new Error(`Unsupported pipelines database schema v${versionRow.user_version}`)
    }
    this.db.exec(SCHEMA_SQL)
    this.db.exec(RUN_LIVE_SCHEMA_SQL)
    if (this.getMeta(RUN_LIVE_EPOCH) === null) {
      this.db
        .prepare('INSERT OR IGNORE INTO meta(key, value) VALUES(?, ?)')
        .run(RUN_LIVE_EPOCH, randomUUID())
    }
    if (versionRow.user_version < PIPELINES_DB_VERSION) {
      this.db.exec(`PRAGMA user_version = ${PIPELINES_DB_VERSION};`)
    }
  }

  /** Serialized atomic transaction with pre- and post-fence verification. */
  transaction<T>(work: () => T): T {
    this.checkFence?.()
    let result: T
    let changes: RunLiveChange[] = []
    this.db.exec('BEGIN IMMEDIATE')
    try {
      result = work()
      settleRunCosts(this.db)
      if (this.onRunChanges) {
        changes = takeRunLiveChanges(this.db)
      }
      this.checkFence?.()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    if (changes.length > 0) {
      this.onRunChanges?.(changes)
    }
    return result
  }

  /** Reads one committed state, so a value always belongs to the position read next to it. */
  read<T>(work: () => T): T {
    this.db.exec('BEGIN')
    try {
      return work()
    } finally {
      this.db.exec('COMMIT')
    }
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined
    return row?.value ?? null
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
      .run(key, value)
  }

  close(): void {
    this.db.close()
  }
}
