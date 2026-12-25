import { z } from 'zod'
import type { EvaluatorVault } from '../dataset/evaluator-vault'
import type { EvaluationsDb } from '../store/evaluations-db'

const partRow = z.object({ rowid: z.number(), review_id: z.string(), text: z.string() })

/** Erases what reviews, rulings, recordings and behaviour records quote of a case whose text is being erased. */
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
  for (const kind of ['recording', 'record']) {
    const parts = db
      .prepare(
        `SELECT rowid, review_id, ${kind} AS text FROM reviewer_${kind}s WHERE project_key = ?`
      )
      .all(projectKey)
      .map((row) => partRow.parse(row))
    for (const { rowid, review_id: reviewId, text } of parts) {
      const { input } = z
        .object({ input: z.string() })
        .parse(JSON.parse(vault.unseal(text, `${reviewId}/${kind}`)))
      if (inputDigests.has(input)) {
        db.prepare(`DELETE FROM reviewer_${kind}s WHERE rowid = ?`).run(rowid)
      }
    }
  }
}
