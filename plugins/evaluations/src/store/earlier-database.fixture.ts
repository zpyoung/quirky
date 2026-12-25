import type { EvaluationsDb } from './evaluations-db'

/** Takes back what version 8 added, so that a test can open an older database. */
export function withoutWorkEvidence({ db }: EvaluationsDb): void {
  db.exec(`DROP TABLE work_imports; DROP TABLE work_records; DROP TABLE work_traces;
    ALTER TABLE dataset_workspaces DROP COLUMN host_workspace_id; PRAGMA user_version = 7;`)
}
