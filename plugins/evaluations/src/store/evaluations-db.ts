import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

/** One entry per schema version. Append entries; never edit one that has shipped. */
const MIGRATIONS = [
  `
CREATE TABLE project_observation (
  project_key TEXT PRIMARY KEY,
  observing INTEGER NOT NULL DEFAULT 1,
  event_cursor TEXT,
  list_cursor TEXT,
  list_pending INTEGER NOT NULL DEFAULT 1,
  listed_at INTEGER,
  provider_state TEXT NOT NULL DEFAULT 'unchecked',
  checked_at INTEGER,
  synced_at INTEGER
) STRICT;

CREATE TABLE observed_runs (
  project_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  scope_id TEXT NOT NULL,
  pipeline_id TEXT NOT NULL,
  pipeline_name TEXT NOT NULL,
  one_off INTEGER NOT NULL,
  status TEXT NOT NULL,
  current_stage_id TEXT,
  definition_kind TEXT NOT NULL,
  definition_id TEXT NOT NULL,
  definition_revision INTEGER NOT NULL,
  definition_digest TEXT NOT NULL,
  started_at TEXT NOT NULL,
  started_ms INTEGER,
  updated_at TEXT NOT NULL,
  finished_at TEXT,
  finished_ms INTEGER,
  archived_at TEXT,
  coverage TEXT NOT NULL,
  cost_currency TEXT,
  cost_micros TEXT,
  cost_quality TEXT NOT NULL,
  purpose TEXT,
  parent_run_id TEXT,
  parent_stage_id TEXT,
  parent_attempt INTEGER,
  detail_state TEXT NOT NULL DEFAULT 'pending',
  detail_revision INTEGER,
  detail_truncated INTEGER NOT NULL DEFAULT 0,
  interventions INTEGER,
  PRIMARY KEY (project_key, run_id)
) STRICT;
CREATE INDEX observed_runs_by_start ON observed_runs(project_key, started_ms DESC, run_id);

CREATE TABLE observed_events (
  project_key TEXT NOT NULL,
  event_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  status TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (project_key, event_id)
) STRICT;
CREATE INDEX observed_events_by_run ON observed_events(project_key, run_id, revision);

CREATE TABLE observed_stages (
  project_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  stage_id TEXT NOT NULL,
  stage_json TEXT NOT NULL,
  PRIMARY KEY (project_key, run_id, ordinal)
) STRICT;

CREATE TABLE detail_queue (
  project_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  wanted_revision INTEGER NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  due_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_key, run_id)
) STRICT;
`
]

const versionRow = z.object({ user_version: z.number() })

export class EvaluationsDb {
  readonly db: DatabaseSync
  private readonly checkFence: () => void

  constructor(directory: string | null, checkFence: () => void = () => {}) {
    this.checkFence = checkFence
    if (directory !== null) {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
    }
    this.db = new DatabaseSync(directory === null ? ':memory:' : join(directory, 'evaluations.db'))
    try {
      this.db.exec('PRAGMA busy_timeout = 2000; PRAGMA journal_mode = WAL;')
      this.migrate()
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private version(): number {
    return versionRow.parse(this.db.prepare('PRAGMA user_version').get()).user_version
  }

  private migrate(): void {
    if (this.version() > MIGRATIONS.length) {
      throw new Error(`Unsupported evaluations database schema v${this.version()}`)
    }
    if (this.version() === MIGRATIONS.length) {
      return
    }
    this.transaction(() => {
      for (let version = this.version(); version < MIGRATIONS.length; version += 1) {
        this.db.exec(`${MIGRATIONS[version]}; PRAGMA user_version = ${version + 1};`)
      }
    })
  }

  transaction<T>(work: () => T): T {
    this.checkFence()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.checkFence()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  close(): void {
    this.db.close()
  }
}
