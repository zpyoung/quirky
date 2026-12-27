import type { EvaluationsDb } from './evaluations-db'

/** Takes back what versions 9 and 10 added, so a test can open a version 8 database. */
export function withoutFamilyOrCorrelation({ db }: EvaluationsDb): void {
  db.exec(`DROP TABLE IF EXISTS task_family_state; DROP TABLE IF EXISTS task_family_groups;
    DROP TABLE IF EXISTS task_family_members;
    ALTER TABLE verification_reads DROP COLUMN correlation_json; PRAGMA user_version = 8;`)
}

/** Takes back what version 8 added, so that a test can open an older database. */
export function withoutWorkEvidence(opened: EvaluationsDb): void {
  withoutFamilyOrCorrelation(opened)
  opened.db.exec(`DROP TABLE work_imports; DROP TABLE work_records; DROP TABLE work_traces;
    ALTER TABLE dataset_workspaces DROP COLUMN host_workspace_id; PRAGMA user_version = 7;`)
}
