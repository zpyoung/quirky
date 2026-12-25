import { z } from 'zod'
import type { EvaluatorVault } from '../dataset/evaluator-vault'
import type { EvaluationsDb } from '../store/evaluations-db'

const recordingRow = z.object({ rowid: z.number(), review_id: z.string(), recording: z.string() })

/** Erases what reviews, rulings and recordings quote of a case whose text is being erased. */
export function eraseReviewsOfCase(
  { db }: EvaluationsDb,
  vault: EvaluatorVault,
  projectKey: string,
  caseKey: string,
  inputDigests: ReadonlySet<string>
): void {
  const tasks = `(experiment_id, task_id) IN (SELECT experiment_id, task_id
     FROM dataset_experiment_cases WHERE project_key = ? AND case_key = ?)`
  for (const statement of [
    `UPDATE reviewer_reviews SET report = NULL WHERE project_key = ? AND ${tasks}`,
    `DELETE FROM reviewer_rulings WHERE project_key = ? AND ${tasks}`
  ]) {
    db.prepare(statement).run(projectKey, projectKey, caseKey)
  }
  const recordings = db
    .prepare('SELECT rowid, review_id, recording FROM reviewer_recordings WHERE project_key = ?')
    .all(projectKey)
    .map((row) => recordingRow.parse(row))
  for (const { rowid, review_id: reviewId, recording } of recordings) {
    const { input } = z
      .object({ input: z.string() })
      .parse(JSON.parse(vault.unseal(recording, `${reviewId}/recording`)))
    if (inputDigests.has(input)) {
      db.prepare('DELETE FROM reviewer_recordings WHERE rowid = ?').run(rowid)
    }
  }
}
