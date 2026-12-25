import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { RECORDS_SCHEMA } from '../records/records-schema'
import { WORK_EVIDENCE_SCHEMA } from '../work-evidence/work-evidence-schema'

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
  // Text about a case, its checks and its results is sealed unless the answers are public.
  `
CREATE TABLE dataset_cases (
  project_key TEXT NOT NULL,
  case_key TEXT NOT NULL,
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL,
  participant_digest TEXT NOT NULL,
  participant TEXT,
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
  OR (NEW.participant IS NOT NULL AND NEW.participant IS NOT OLD.participant)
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
  passed INTEGER NOT NULL,
  checks TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (project_key, case_key, revision)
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
  shortfalls TEXT NOT NULL,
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
`,
  // Plans, reports and rulings can quote a case, so they are sealed unless the answers are public.
  `
CREATE TABLE reviewer_experiments (
  project_key TEXT NOT NULL,
  review_id TEXT NOT NULL,
  plan TEXT NOT NULL,
  plan_digest TEXT NOT NULL,
  refusals_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('planned', 'refused', 'approved', 'stopped', 'finished')),
  stop_reason TEXT,
  experiment_id TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  approved_by TEXT,
  approved_at INTEGER,
  PRIMARY KEY (project_key, review_id)
) STRICT;
CREATE TRIGGER reviewer_experiments_immutable BEFORE UPDATE ON reviewer_experiments
WHEN NEW.plan IS NOT OLD.plan OR NEW.plan_digest IS NOT OLD.plan_digest
  OR (OLD.experiment_id IS NOT NULL AND NEW.experiment_id IS NOT OLD.experiment_id)
BEGIN SELECT RAISE(ABORT, 'reviewer_experiment_is_immutable'); END;

-- Apart from their plan, so that erasing a case can erase what they quote of it.
CREATE TABLE reviewer_recordings (
  project_key TEXT NOT NULL,
  review_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  recording TEXT NOT NULL,
  PRIMARY KEY (project_key, review_id, ordinal)
) STRICT;

CREATE TABLE reviewer_reviews (
  project_key TEXT NOT NULL,
  review_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  experiment_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  arm_id TEXT NOT NULL,
  repeat INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'planned'
    CHECK (state IN ('planned', 'opening', 'running', 'completed', 'incomplete')),
  workspace_id TEXT,
  host_workspace_id TEXT,
  session_id TEXT,
  input TEXT,
  report TEXT,
  reason TEXT,
  ran INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER,
  deadline_at INTEGER,
  duration_ms INTEGER,
  spend_json TEXT,
  PRIMARY KEY (project_key, review_id, position),
  UNIQUE (project_key, review_id, task_id, arm_id, repeat)
) STRICT;
CREATE INDEX reviewer_reviews_by_task ON reviewer_reviews(project_key, experiment_id, task_id);
CREATE INDEX reviewer_reviews_by_workspace ON reviewer_reviews(workspace_id);

CREATE TABLE reviewer_rulings (
  project_key TEXT NOT NULL,
  review_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  ruling TEXT NOT NULL,
  by TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (project_key, review_id, group_id)
) STRICT;
`,
  // Delivery outcomes. What was seen or decided is only ever added to; reports are worked out from it.
  `
CREATE TABLE outcome_tracking (
  project_key TEXT PRIMARY KEY,
  tracking INTEGER NOT NULL,
  run_records TEXT NOT NULL DEFAULT 'unchecked',
  issue_records TEXT NOT NULL DEFAULT 'unchecked'
) STRICT;
CREATE TABLE outcome_rules (
  project_key TEXT NOT NULL,
  version INTEGER NOT NULL,
  rule_json TEXT NOT NULL,
  by TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (project_key, version)
) STRICT;
CREATE TABLE outcome_issues (
  project_key TEXT NOT NULL,
  issue_key TEXT NOT NULL,
  namespace TEXT NOT NULL,
  external_id TEXT NOT NULL,
  uid TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY (project_key, issue_key)
) STRICT;
CREATE TABLE outcome_pull_requests (
  project_key TEXT NOT NULL,
  pr_key TEXT NOT NULL,
  url TEXT,
  title TEXT,
  branch TEXT,
  repo_id TEXT,
  mentions_json TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, pr_key)
) STRICT;
CREATE TABLE outcome_links (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('run-issue', 'run-pull-request', 'pull-request-issue')),
  from_key TEXT NOT NULL,
  to_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('proposed', 'confirmed', 'rejected')),
  source TEXT NOT NULL,
  evidence TEXT,
  by TEXT,
  note TEXT,
  at INTEGER NOT NULL
) STRICT;
CREATE INDEX outcome_links_by_pair ON outcome_links(project_key, kind, from_key, to_key, seq);
CREATE TABLE outcome_observations (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_key TEXT NOT NULL,
  observation_id TEXT NOT NULL,
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('issue', 'run', 'pull-request')),
  subject_key TEXT NOT NULL,
  fact TEXT NOT NULL,
  value TEXT NOT NULL,
  detail_json TEXT,
  source TEXT NOT NULL,
  evidence TEXT,
  by TEXT,
  note TEXT,
  occurred_at INTEGER NOT NULL,
  recorded_at INTEGER NOT NULL,
  UNIQUE (project_key, observation_id)
) STRICT;
CREATE INDEX outcome_observations_by_subject
  ON outcome_observations(project_key, subject_kind, subject_key, fact, seq);
CREATE TABLE outcome_retractions (
  project_key TEXT NOT NULL,
  observation_id TEXT NOT NULL,
  by TEXT NOT NULL,
  note TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (project_key, observation_id)
) STRICT;
CREATE TABLE outcome_charges (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_key TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  issue_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  currency TEXT,
  micros TEXT,
  source TEXT NOT NULL,
  evidence TEXT,
  by TEXT,
  note TEXT,
  occurred_at INTEGER NOT NULL,
  recorded_at INTEGER NOT NULL
) STRICT;
CREATE INDEX outcome_charges_by_operation ON outcome_charges(project_key, operation_id, seq);
CREATE TABLE outcome_checkpoints (
  project_key TEXT NOT NULL,
  pr_key TEXT NOT NULL,
  day INTEGER NOT NULL,
  due_at INTEGER NOT NULL,
  next_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'checking', 'done', 'incomplete')),
  attempts INTEGER NOT NULL DEFAULT 0,
  checked_at INTEGER,
  result_json TEXT,
  PRIMARY KEY (project_key, pr_key, day)
) STRICT;
CREATE TABLE outcome_run_reads (
  project_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  charge_ids_json TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  due_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_key, run_id)
) STRICT;
CREATE TRIGGER outcome_links_append_only BEFORE UPDATE ON outcome_links
BEGIN SELECT RAISE(ABORT, 'outcome_history_is_append_only'); END;
CREATE TRIGGER outcome_observations_append_only BEFORE UPDATE ON outcome_observations
BEGIN SELECT RAISE(ABORT, 'outcome_history_is_append_only'); END;
CREATE TRIGGER outcome_charges_append_only BEFORE UPDATE ON outcome_charges
BEGIN SELECT RAISE(ABORT, 'outcome_history_is_append_only'); END;
CREATE TRIGGER outcome_rules_append_only BEFORE UPDATE ON outcome_rules
BEGIN SELECT RAISE(ABORT, 'outcome_history_is_append_only'); END;
`,
  `
CREATE TABLE verification_records (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  record_key TEXT NOT NULL,
  record_json TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  UNIQUE (project_key, record_key)
) STRICT;
CREATE TABLE verification_reads (
  project_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  coverage TEXT NOT NULL CHECK (coverage IN ('complete', 'partial')),
  members_json TEXT NOT NULL,
  PRIMARY KEY (project_key, run_id)
) STRICT;
CREATE TABLE verification_statements (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_key TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  record_key TEXT NOT NULL,
  statement_json TEXT NOT NULL,
  by TEXT NOT NULL,
  note TEXT NOT NULL,
  evidence TEXT,
  at INTEGER NOT NULL,
  UNIQUE (project_key, operation_id)
) STRICT;
CREATE TRIGGER verification_records_append_only BEFORE UPDATE ON verification_records
BEGIN SELECT RAISE(ABORT, 'outcome_history_is_append_only'); END;
CREATE TRIGGER verification_statements_append_only BEFORE UPDATE ON verification_statements
BEGIN SELECT RAISE(ABORT, 'outcome_history_is_append_only'); END;
-- Runs already read have checks and findings that version 4 left behind.
UPDATE outcome_run_reads SET revision = 0;
`,
  RECORDS_SCHEMA,
  WORK_EVIDENCE_SCHEMA
]

const versionRow = z.object({ user_version: z.number() })

export class EvaluationsDb {
  readonly db: DatabaseSync
  private readonly checkFence: () => void
  private inTransaction = false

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

  /** One inside another joins it, so both are kept or neither is. */
  transaction<T>(work: () => T): T {
    if (this.inTransaction) {
      return work()
    }
    this.checkFence()
    this.db.exec('BEGIN IMMEDIATE')
    this.inTransaction = true
    try {
      const result = work()
      this.checkFence()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    } finally {
      this.inTransaction = false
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
