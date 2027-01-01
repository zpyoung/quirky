import { z } from 'zod'
import { ATTEMPT_FOLDER } from '../experiments/attempt-folder-record'
import { EXPERIMENT as EXPERIMENT_RUN } from '../experiments/experiment-run'
import { MEASURED_TRIAL } from '../experiments/measured-approval'
import { LOOP_PAIRED_RUN } from '../loops/loop-paired-run'
import { deleteAnalyses } from '../proposals/analysis-deletion'
import { ANALYSIS_KIND, analysisCatalog } from '../proposals/analysis-record'
import { relistProposals } from '../proposals/proposal-store'
import { catalogKey } from '../proposals/record-catalog'
import { openRecords } from '../records/sealed-records'
import { FRONTIER_EVENT } from '../search/frontier-store'
import type { EvaluationsDb } from '../store/evaluations-db'
import type { EvaluatorVault } from './evaluator-vault'

const isSealed = (column: string) => `json_extract(${column}, '$.kind') = 'sealed'`
const without = (parent: string, key: string) => `(${key}) NOT IN (SELECT ${key} FROM ${parent})`

const CASE = 'project_key, case_key'
const REVISION = 'project_key, case_key, revision'
const EXPERIMENT = 'project_key, experiment_id'
const REVIEW = 'project_key, review_id'
const STATE = 'project_key, state_id'

/** A search names the attempts of one candidate by its own ID, a colon and the candidate's. */
const ownerOf = (id: string) => `substr(${id}, 1, instr(${id} || ':', ':') - 1)`

/**
 * Records with the same ID belong together, such as an experiment's ledger and its plan. Without one
 * of them, or without the work it waits for, the rest can't go on or be shown, so all of it goes.
 */
const UNREADABLE_RECORDS = `CREATE TEMP TABLE unreadable_records AS
  WITH unreadable(${STATE}) AS (
    SELECT ${STATE} FROM evaluation_states WHERE ${isSealed('state_json')}
    UNION SELECT ${STATE} FROM evaluation_sends
      WHERE ${isSealed('request_json')} OR ${isSealed('reply_json')}
    UNION SELECT project_key, ${ownerOf('review_id')} FROM reviewer_recordings
      WHERE ${isSealed('recording')}
    -- A loop's run is not sealed itself, but it compares attempts on cases that go.
    UNION SELECT ${STATE} FROM evaluation_states
      WHERE kind = '${LOOP_PAIRED_RUN}'
        AND (project_key, json_extract(state_json, '$.datasetExperimentId')) IN (
          SELECT ${EXPERIMENT} FROM dataset_experiment_cases WHERE (${REVISION}) IN (
            SELECT ${REVISION} FROM dataset_cases WHERE answers_public = 0))
    -- A withdrawal that nobody can read may be about what these would still add to the trade-offs.
    UNION SELECT ${STATE} FROM evaluation_states
      WHERE kind = '${EXPERIMENT_RUN}' AND is_open = 1 AND project_key IN (
        SELECT project_key FROM evaluation_states
        WHERE kind = '${FRONTIER_EVENT}' AND ${isSealed('state_json')}))
  SELECT * FROM unreadable
  UNION SELECT ${STATE} FROM evaluation_sends
    WHERE (project_key, reference) IN (SELECT * FROM unreadable)`

const isUnreadable = (id: string) => `(project_key, ${id}) IN (SELECT * FROM unreadable_records)`

/** Their state ID is a workspace's, so only their content says which experiment they belong to. */
const FOLDER_KINDS = `'${ATTEMPT_FOLDER}', '${MEASURED_TRIAL}'`

/** Returns the folders that people and agents had for attempts. */
const DELETE_STATES = `DELETE FROM evaluation_states WHERE ${isUnreadable('state_id')}
  OR (kind IN (${FOLDER_KINDS})
    AND ${isUnreadable(ownerOf("json_extract(json_extract(state_json, '$.text'), '$.experimentId')"))})
  RETURNING CASE WHEN kind IN (${FOLDER_KINDS}) THEN state_id END AS workspace_id`

/** What is left of a project's analyses is of no use without the others or their list. */
const UNREADABLE_ANALYSES = `SELECT DISTINCT project_key FROM evaluation_states
  WHERE ${isSealed('state_json')}
    AND (kind = '${ANALYSIS_KIND}' OR (kind = ? AND state_id = ?))`

/** In this order: what comes later goes because of what went before it. */
const DELETIONS = [
  'DROP TABLE unreadable_records',
  `DELETE FROM evaluation_sends WHERE (project_key, state_kind, state_id) NOT IN
     (SELECT project_key, kind, state_id FROM evaluation_states)`,
  `DELETE FROM evaluation_documents WHERE ${isSealed('document_json')}`,
  'DELETE FROM dataset_cases WHERE answers_public = 0',
  `DELETE FROM dataset_freezes WHERE ${isSealed('shortfalls')}`,
  // With some of its cases, or without its plan, an experiment would show the wrong figures.
  `DELETE FROM dataset_experiments WHERE (${EXPERIMENT}) IN (
     SELECT ${EXPERIMENT} FROM dataset_experiment_cases WHERE ${without('dataset_cases', REVISION)}
     UNION ALL SELECT ${EXPERIMENT} FROM reviewer_experiments
     WHERE experiment_id IS NOT NULL AND ${isSealed('plan')})`,
  `DELETE FROM reviewer_experiments WHERE ${isSealed('plan')}
     OR (experiment_id IS NOT NULL AND ${without('dataset_experiments', EXPERIMENT)})`,
  `DELETE FROM dataset_case_events WHERE ${without('dataset_cases', REVISION)}`,
  `DELETE FROM dataset_case_checks WHERE ${without('dataset_cases', REVISION)}`,
  `DELETE FROM dataset_exposures WHERE ${without('dataset_cases', CASE)}`,
  `DELETE FROM dataset_freeze_cases WHERE ${without('dataset_freezes', 'project_key, freeze_id')}`,
  `DELETE FROM dataset_experiment_cases WHERE ${without('dataset_experiments', EXPERIMENT)}`,
  `DELETE FROM dataset_results WHERE ${without('dataset_experiments', EXPERIMENT)}`,
  // Attempts that a person recorded are kept here too, for an experiment or a search.
  `DELETE FROM reviewer_recordings WHERE ${without('reviewer_experiments', REVIEW)}
     AND (project_key, ${ownerOf('review_id')}) NOT IN (SELECT ${STATE} FROM evaluation_states)`,
  `DELETE FROM reviewer_records WHERE ${without('reviewer_experiments', REVIEW)}`,
  `DELETE FROM reviewer_rulings WHERE ${without('reviewer_experiments', REVIEW)}`,
  // Redacting a private revision seals the notes on a case's public ones too.
  `UPDATE dataset_case_events SET note = NULL WHERE ${isSealed('note')}`
]

/**
 * Deletes what only a lost key could open, and what is left of it, in every project: one key seals
 * them all. Returns the workspaces of the reviews and attempts it deleted, for the caller to close.
 */
export function deleteUnreadableCases(store: EvaluationsDb, vault: EvaluatorVault): string[] {
  const workspacesOf = (deletion: string): string[] =>
    store.db
      .prepare(deletion)
      .all()
      .map((row) => z.object({ workspace_id: z.string().nullable() }).parse(row).workspace_id)
      .filter((id) => id !== null)
  return store.erase(() => {
    const { kind, stateId } = catalogKey('', analysisCatalog.name)
    for (const row of store.db.prepare(UNREADABLE_ANALYSES).all(kind, stateId)) {
      deleteAnalyses(store, z.object({ project_key: z.string() }).parse(row).project_key)
    }
    store.db.exec(UNREADABLE_RECORDS)
    const attempts = workspacesOf(DELETE_STATES)
    for (const statement of DELETIONS) {
      store.db.exec(statement)
    }
    const reviews = workspacesOf(
      `DELETE FROM reviewer_reviews WHERE ${without('reviewer_experiments', REVIEW)}
       RETURNING workspace_id`
    )
    relistProposals(store, openRecords(store, vault))
    return [...attempts, ...reviews]
  })
}
