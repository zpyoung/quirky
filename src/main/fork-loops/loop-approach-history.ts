import type { ProgressInput, RefereeAttempt } from '../../packages/plugin-sdk/referee'
import type { LoopAttempt } from '../../shared/fork-loops/loop-attempt'
import { comparableClaim } from '../../shared/fork-loops/loop-attempt-signals'
import { attemptName } from '../../shared/fork-loops/loop-checkpoint'
import { sha256Of } from './loop-artifact-store'

/**
 * Which attempts took the same approach, by what their workers said and which files they changed.
 * A worker's words can only show that two attempts are one approach, never that they differ, so
 * rewording can't hide a repeat. Null when no worker said anything.
 */
export function approachHistory(
  attempts: readonly RefereeAttempt[],
  filed: readonly Pick<LoopAttempt, 'n' | 'attempt' | 'claimed'>[]
): ProgressInput['approaches'] {
  const claims = new Map(
    filed.flatMap((entry) => {
      const claim = comparableClaim(entry.claimed.approach)
      return claim === null ? [] : [[attemptName(entry), sha256Of(claim)]]
    })
  )
  if (!attempts.some(({ attempt }) => claims.has(attempt))) {
    return null
  }
  const known = new Map<string, string>()
  return attempts.flatMap(({ attempt, approach: files }) => {
    const marks = [claims.get(attempt), files].filter((mark) => mark != null)
    const approach = marks.flatMap((mark) => known.get(mark) ?? []).at(0) ?? marks.at(0)
    if (approach === undefined) {
      return []
    }
    marks.forEach((mark) => known.set(mark, approach))
    return [{ attempt, approach }]
  })
}
