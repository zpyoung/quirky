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
`,
  // `facts`, `answers`, notes and check details are sealed unless the answers are public.
  `
CREATE TABLE dataset_cases (
  project_key TEXT NOT NULL,
  case_key TEXT NOT NULL,
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL,
  participant_digest TEXT NOT NULL,
  participant_json TEXT,
  facts TEXT NOT NULL,
  answers TEXT,
  answers_public INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'admitted', 'rejected', 'withdrawn')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, case_key, revision)
) STRICT;
CREATE TRIGGER dataset_cases_immutable BEFORE UPDATE ON dataset_cases
WHEN NEW.project_key IS NOT OLD.project_key OR NEW.case_key IS NOT OLD.case_key
  OR NEW.revision IS NOT OLD.revision OR NEW.digest IS NOT OLD.digest
  OR NEW.participant_digest IS NOT OLD.participant_digest
  OR (NEW.participant_json IS NOT NULL AND NEW.participant_json IS NOT OLD.participant_json)
  OR (NEW.answers IS NOT NULL AND NEW.answers IS NOT OLD.answers)
  OR (NEW.facts IS NOT OLD.facts AND NEW.status IS NOT 'withdrawn')
  OR (OLD.status = 'withdrawn' AND NEW.status IS NOT 'withdrawn')
BEGIN SELECT RAISE(ABORT, 'case_revision_is_immutable'); END;

CREATE TABLE dataset_case_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_key TEXT NOT NULL,
  case_key TEXT NOT NULL,
  revision INTEGER NOT NULL,
  action TEXT NOT NULL,
  by TEXT NOT NULL,
  note TEXT,
  at INTEGER NOT NULL
) STRICT;
CREATE INDEX dataset_case_events_by_case ON dataset_case_events(project_key, case_key, seq);

CREATE TABLE dataset_case_checks (
  project_key TEXT NOT NULL,
  case_key TEXT NOT NULL,
  revision INTEGER NOT NULL,
  part TEXT NOT NULL,
  passed INTEGER NOT NULL,
  detail TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (project_key, case_key, revision, part)
) STRICT;

CREATE TABLE dataset_exposures (
  project_key TEXT NOT NULL,
  case_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (project_key, case_key, kind, source)
) STRICT;

CREATE TABLE dataset_freezes (
  project_key TEXT NOT NULL,
  freeze_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  shortfalls_json TEXT NOT NULL,
  by TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (project_key, freeze_id),
  UNIQUE (project_key, number)
) STRICT;
CREATE TABLE dataset_freeze_cases (
  project_key TEXT NOT NULL,
  freeze_id TEXT NOT NULL,
  case_key TEXT NOT NULL,
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL,
  partition TEXT NOT NULL,
  PRIMARY KEY (project_key, freeze_id, case_key)
) STRICT;

CREATE TABLE dataset_experiments (
  project_key TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  freeze_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  subjects_json TEXT NOT NULL,
  unreplayable_reason TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY (project_key, experiment_id)
) STRICT;
CREATE TABLE dataset_experiment_cases (
  project_key TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  case_key TEXT NOT NULL,
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL,
  PRIMARY KEY (project_key, experiment_id, task_id)
) STRICT;
CREATE INDEX dataset_experiment_cases_by_case ON dataset_experiment_cases(project_key, case_key);

CREATE TABLE dataset_results (
  project_key TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  detail TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY (project_key, experiment_id, task_id, subject, attempt)
) STRICT;

CREATE TABLE dataset_workspaces (
  project_key TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  audience TEXT NOT NULL CHECK (audience IN ('participant', 'evaluator')),
  path TEXT NOT NULL,
  at INTEGER NOT NULL,
  removed_at INTEGER,
  PRIMARY KEY (project_key, workspace_id)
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

  /** Overwrites what `work` removes, so deleted text can't be read back from the file. */
  erase<T>(work: () => T): T {
    this.db.exec('PRAGMA secure_delete = ON')
    try {
      return this.transaction(work)
    } finally {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA secure_delete = OFF')
    }
  }

  close(): void {
    this.db.close()
  }
}
