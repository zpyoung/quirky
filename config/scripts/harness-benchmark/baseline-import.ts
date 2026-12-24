import type { BaselineAttempt, BaselineCoverage, BaselineExport } from './baseline-export-v1.ts'
import { coverageOf, isWithheld } from './baseline-export-v1.ts'
import { digestOf } from './run-records-v1.ts'

/** Attempts from any number of baselines, by the record id that stays the same between exports. */
export type ImportedAttempts = ReadonlyMap<string, BaselineAttempt>

export type BaselineImport =
  | { ok: true; attempts: ImportedAttempts; added: number; duplicates: number }
  | { ok: false; problems: string[] }

const contentDigest = (attempt: BaselineAttempt): string =>
  isWithheld(attempt) ? digestOf(attempt) : attempt.recordDigest

/**
 * Adds the attempts of a baseline that `readBaselineExport` accepted. One that is already there
 * counts once. One that is there with another result refuses the whole baseline.
 */
export function importBaseline(
  held: ImportedAttempts,
  { records, withheld }: BaselineExport
): BaselineImport {
  const attempts = new Map(held)
  const problems: string[] = []
  let duplicates = 0
  for (const attempt of [...records, ...withheld.records]) {
    const { recordId } = attempt
    const known = held.get(recordId)
    if (!known) {
      attempts.set(recordId, attempt)
    } else if (contentDigest(known) === contentDigest(attempt)) {
      duplicates += 1
    } else {
      problems.push(`record ${recordId} was imported before with another result`)
    }
  }
  return problems.length > 0
    ? { ok: false, problems }
    : { ok: true, attempts, added: attempts.size - held.size, duplicates }
}

export const importedCoverage = (attempts: ImportedAttempts): BaselineCoverage =>
  coverageOf([...attempts.values()])
