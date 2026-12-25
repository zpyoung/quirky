import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

const countRow = z.object({ count: z.number() })

/**
 * How many other experiments had a review of one of its cases end before its own last one did. One
 * that never started doesn't count, because nobody saw the case. What runs later can't change that,
 * so the count of an experiment that has ended stays the same.
 */
export function countEarlierComparisons(
  db: DatabaseSync,
  projectKey: string,
  experimentId: string
): number {
  const row = db
    .prepare(
      `SELECT COUNT(DISTINCT used.experiment_id) AS count FROM dataset_experiment_cases chosen
        JOIN dataset_experiment_cases used
          ON used.project_key = chosen.project_key
          AND used.case_key = chosen.case_key
          AND used.experiment_id <> chosen.experiment_id
        JOIN reviewer_reviews review
          ON review.project_key = used.project_key
          AND review.experiment_id = used.experiment_id
          AND review.task_id = used.task_id
          AND review.state IN ('completed', 'incomplete')
          AND review.ran = 1
        WHERE chosen.project_key = ? AND chosen.experiment_id = ?
          AND COALESCE(review.ended_at, 0) < (
            SELECT MAX(own.ended_at) FROM reviewer_reviews own
            WHERE own.project_key = chosen.project_key
              AND own.experiment_id = chosen.experiment_id
          )`
    )
    .get(projectKey, experimentId)
  return countRow.parse(row).count
}
