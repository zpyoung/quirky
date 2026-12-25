import type { EvaluationMetric } from './evidence-records'
import {
  bettingMeanInterval,
  boundedDeltaInterval,
  boundedMeanInterval,
  type MeanInterval,
  type ValueBounds
} from './mean-interval'
import type { UnitRange } from './unit-range'

type RangedMetric = Pick<EvaluationMetric, 'category' | 'range'>

/** An amount can't be negative. Only a stated range gives it a ceiling. */
const statedBounds = ({ range }: RangedMetric): ValueBounds => range ?? { min: 0, max: null }

/**
 * Mean of one group. A score can't leave its range, so a missing one counts as the worst. A missing
 * amount may have broken its bound, so it leaves that end open.
 */
export function metricMeanInterval(
  metric: RangedMetric,
  units: readonly UnitRange[],
  tail: number,
  bounds = statedBounds(metric)
): MeanInterval {
  return metric.category === 'quality' && metric.range
    ? boundedMeanInterval(units, metric.range, tail)
    : bettingMeanInterval(units, bounds, tail)
}

/** Mean of paired differences. `bounds` are those of a single value, not of a difference. */
export function pairedMetricInterval(
  metric: RangedMetric,
  deltas: readonly UnitRange[],
  tail: number,
  bounds = statedBounds(metric)
): MeanInterval {
  const { category, range } = metric
  const { min, max } = bounds
  const width = min === null || max === null ? null : max - min
  return category === 'quality' && range
    ? boundedDeltaInterval(deltas, range.max - range.min, tail)
    : bettingMeanInterval(deltas, { min: width === null ? null : -width, max: width }, tail)
}
