import type { EvaluationRecords } from './evaluation-records'

class Rollback extends Error {}

/**
 * Does the real work and takes all of it back, so its answer is exactly what would happen now. Never
 * call it inside another transaction, which would keep the work.
 */
export function rolledBack<T>(records: Pick<EvaluationRecords, 'transaction'>, work: () => T): T {
  const answers: T[] = []
  try {
    records.transaction(() => {
      answers.push(work())
      throw new Rollback()
    })
  } catch (error) {
    if (!(error instanceof Rollback)) {
      throw error
    }
  }
  return answers[0]
}
