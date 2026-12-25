import type { ProgressVerdict } from './adaptive-observation'
import type { LoopComparedResult } from './loop-checkpoint'

/** Finds the result that `seq` is one measurement of. */
export function standsFor(seq: number): (result: LoopComparedResult) => boolean {
  return ({ checkpoint, replaces }) => checkpoint === seq || replaces.includes(seq)
}

const firstMeasuredAt = ({ checkpoint, replaces }: LoopComparedResult): number =>
  Math.min(checkpoint, ...replaces)

/** Results that beat each other in a circle are all kept, so none of them is worse. */
function beats(better: LoopComparedResult, worse: LoopComparedResult): boolean {
  return worse.standing === 'infeasible'
    ? better.selectable
    : worse.dominatedBy.some(({ checkpoint }) => checkpoint === better.checkpoint) &&
        !worse.reasons.some(({ code }) => code === 'tolerance_cycle')
}

/** Whether the comparison ranks the result of one checkpoint below that of another. */
export function isBeatenResult(
  results: readonly LoopComparedResult[],
  checkpoint: number,
  by: number
): boolean {
  const worse = results.find(standsFor(checkpoint))
  const better = results.find(standsFor(by))
  return worse !== undefined && better !== undefined && beats(better, worse)
}

/**
 * What a checkpoint added to the results before it. One measure traded for another, an overlap of
 * readings and a number not read often enough all stay unknown, as the comparison leaves them.
 */
export function resultProgress(
  results: readonly LoopComparedResult[],
  checkpoint: number
): ProgressVerdict {
  const own = results.find(standsFor(checkpoint))
  if (!own || !['frontier', 'dominated', 'infeasible'].includes(own.standing)) {
    return 'unknown'
  }
  // the same files again are the same result, whatever this measurement of them read
  if (firstMeasuredAt(own) < checkpoint) {
    return 'no-material-change'
  }
  const earlier = results.filter((result) => firstMeasuredAt(result) < checkpoint)
  if (earlier.some((result) => beats(result, own))) {
    return 'regression'
  }
  if (own.standing === 'infeasible') {
    return 'unknown'
  }
  const isAmongEarlier = (seq: number): boolean =>
    earlier.some((result) => result.checkpoint === seq)
  if (own.tiedWith.some(isAmongEarlier)) {
    return 'no-material-change'
  }
  if (own.uncertainAgainst.some(isAmongEarlier)) {
    return 'unknown'
  }
  const isFirstToQualify =
    earlier.length > 0 && earlier.every(({ standing }) => standing === 'infeasible')
  const unbeaten = earlier.filter((result) => !earlier.some((other) => beats(other, result)))
  return isFirstToQualify || unbeaten.some((result) => beats(own, result)) ? 'progress' : 'unknown'
}
