import { z } from 'zod'
import type { EvaluationsDb } from '../store/evaluations-db'

const isSealed = (column: string) => `json_extract(${column}, '$.kind') = 'sealed'`
const without = (parent: string, key: string) => `(${key}) NOT IN (SELECT ${key} FROM ${parent})`

const CASE = 'project_key, case_key'
const REVISION = 'project_key, case_key, revision'
const EXPERIMENT = 'project_key, experiment_id'
const REVIEW = 'project_key, review_id'

/** In this order: what comes later goes because of what went before it. */
const DELETIONS = [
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
  `DELETE FROM reviewer_recordings WHERE ${without('reviewer_experiments', REVIEW)}`,
  `DELETE FROM reviewer_rulings WHERE ${without('reviewer_experiments', REVIEW)}`,
  // Redacting a private revision seals the notes on a case's public ones too.
  `UPDATE dataset_case_events SET note = NULL WHERE ${isSealed('note')}`
]

/**
 * Deletes what only a lost key could open, and what is left of it, in every project: one key seals
 * them all. Returns the workspaces of the reviews it deleted, for the caller to close.
 */
export function deleteUnreadableCases(store: EvaluationsDb): string[] {
  return store.erase(() => {
    for (const statement of DELETIONS) {
      store.db.exec(statement)
    }
    return store.db
      .prepare(
        `DELETE FROM reviewer_reviews WHERE ${without('reviewer_experiments', REVIEW)}
         RETURNING workspace_id`
      )
      .all()
      .map((row) => z.object({ workspace_id: z.string().nullable() }).parse(row).workspace_id)
      .filter((id) => id !== null)
  })
}
