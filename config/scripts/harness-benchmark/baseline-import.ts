import type { BaselineAttempt, BaselineCoverage, BaselineExport } from './baseline-export-v1.ts'
import { coverageOf, isWithheld } from './baseline-export-v1.ts'
import { digestOf } from './run-records-v1.ts'

/** What any number of baselines have given so far. */
export type ImportedBaselines = {
  /** By the record id that stays the same between exports. */
  attempts: ReadonlyMap<string, BaselineAttempt>
  /** The digest of the tasks and settings of each run, by run id. */
  runs: ReadonlyMap<string, string>
}

export const NOTHING_IMPORTED: ImportedBaselines = { attempts: new Map(), runs: new Map() }

export type BaselineImport =
  | { ok: true; imported: ImportedBaselines; added: number; duplicates: number }
  | { ok: false; problems: string[] }

/** Whether two attempts with one record id agree. A withheld one shows only its status. */
const hasSameResult = (known: BaselineAttempt, attempt: BaselineAttempt): boolean =>
  isWithheld(known) || isWithheld(attempt)
    ? known.armId === attempt.armId && known.status === attempt.status
    : known.recordDigest === attempt.recordDigest

/**
 * Adds the attempts of a baseline that `readBaselineExport` accepted. One that is already there
 * counts once, and its content is kept if either baseline holds it. The whole baseline is refused if
 * one is there with another result, or if the run is there with other tasks or settings, arms
 * included: the same run id with another arm configuration is another run, never more attempts.
 */
export function importBaseline(
  held: ImportedBaselines,
  { corpus, run, arms, records, withheld }: BaselineExport
): BaselineImport {
  const armIdentities = [...arms, ...withheld.arms]
    .map(({ armId, role, configurationDigest }) => ({ armId, role, configurationDigest }))
    .sort((left, right) => {
      if (left.armId !== right.armId) {
        return left.armId > right.armId ? 1 : -1
      }
      if (left.configurationDigest !== right.configurationDigest) {
        return left.configurationDigest > right.configurationDigest ? 1 : -1
      }
      if (left.role !== right.role) {
        return left.role > right.role ? 1 : -1
      }
      return 0
    })
  const runDigest = digestOf({ corpus, run, arms: armIdentities })
  if ((held.runs.get(run.runId) ?? runDigest) !== runDigest) {
    return {
      ok: false,
      problems: [`run ${run.runId} was imported before with other tasks or settings`]
    }
  }
  const attempts = new Map(held.attempts)
  const problems: string[] = []
  let duplicates = 0
  for (const attempt of [...records, ...withheld.records]) {
    const { recordId } = attempt
    const known = held.attempts.get(recordId)
    if (known && !hasSameResult(known, attempt)) {
      problems.push(`record ${recordId} was imported before with another result`)
      continue
    }
    duplicates += known ? 1 : 0
    if (!known || isWithheld(known)) {
      attempts.set(recordId, attempt)
    }
  }
  return problems.length > 0
    ? { ok: false, problems }
    : {
        ok: true,
        imported: { attempts, runs: new Map(held.runs).set(run.runId, runDigest) },
        added: attempts.size - held.attempts.size,
        duplicates
      }
}

export const importedCoverage = ({ attempts }: ImportedBaselines): BaselineCoverage =>
  coverageOf([...attempts.values()])
