import type { AdaptiveTrendPoint } from '../../../../shared/fork-loops/adaptive-loop-view'
import type { LoopObjective } from '../../../../shared/fork-loops/adaptive-objective'

export type TrendChange =
  | 'first'
  | 'progress'
  | 'no-material-change'
  | 'regression'
  | 'in-bounds'
  | 'out-of-bounds'
  | 'unknown'

/** Each reading against the last one that was known. A missing reading is never compared. */
export function trendChanges(
  points: readonly AdaptiveTrendPoint[],
  objective: Exclude<LoopObjective, { kind: 'complete' }>
): TrendChange[] {
  let previous: number | null = null
  return points.map(({ value }) => {
    if (value === null) {
      return 'unknown'
    }
    if (objective.kind === 'maintain') {
      const { min = -Infinity, max = Infinity } = objective.healthy
      return value >= min && value <= max ? 'in-bounds' : 'out-of-bounds'
    }
    const before = previous
    previous = value
    if (before === null) {
      return 'first'
    }
    const gain = objective.direction === 'increase' ? value - before : before - value
    return gain >= objective.minimumChange
      ? 'progress'
      : gain <= -objective.minimumChange
        ? 'regression'
        : 'no-material-change'
  })
}
