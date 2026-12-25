import type { Repo } from '../../shared/repo-types'
import type { CheckUnsupportedReason } from '../../shared/plugins/plugin-check-contract'
import type { CheckRun, ObservedCheck } from './plugin-check-identity'

export type CheckQuery = { revision: string; check: string; runId?: string }
export type FoundCheck =
  | { state: 'found'; run: CheckRun; seen: ObservedCheck }
  | { state: 'unsupported'; reason: CheckUnsupportedReason }

/** Reads runs that already exist. An adapter has no way to start or rerun one. */
export type CheckProvider = {
  findCheck(repo: Repo, query: CheckQuery): Promise<FoundCheck>
  readRun(repo: Repo, run: CheckRun): Promise<ObservedCheck[]>
}

export const unsupportedCheck = (reason: CheckUnsupportedReason): FoundCheck => ({
  state: 'unsupported',
  reason
})

/** Picks the one check of the run that ran on exactly this revision. */
export function matchRunCheck(
  run: CheckRun,
  checks: ObservedCheck[],
  { revision, check }: CheckQuery
): FoundCheck {
  const named = checks.filter((seen) => seen.name === check)
  const latest = named.filter((seen) => !named.some((other) => other.attempt > seen.attempt))
  const [seen] = latest
  if (!seen) {
    return unsupportedCheck('run_unidentified')
  }
  if (latest.length > 1) {
    return unsupportedCheck('check_ambiguous')
  }
  return seen.revision === revision
    ? { state: 'found', run, seen }
    : unsupportedCheck('revision_mismatch')
}

/** The run to follow for a check name, or why no single one can be named. */
export function soleRunId(
  runIds: (number | undefined)[],
  requested: string | undefined
): { runId: string } | { reason: CheckUnsupportedReason } {
  if (requested) {
    return { runId: requested }
  }
  if (!runIds.length) {
    return { reason: 'check_not_found' }
  }
  const known = new Set(runIds)
  const [runId] = known
  if (known.size > 1) {
    return { reason: 'check_ambiguous' }
  }
  return runId === undefined ? { reason: 'run_unidentified' } : { runId: String(runId) }
}
