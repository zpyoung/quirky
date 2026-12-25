import type { Measurement } from './evidence-records'
import type { UnitRange } from './unit-range'

/** What no unit can be below or above. Null when nothing guarantees it. */
export type ValueBounds = { min: number | null; max: number | null }

type IntervalEnds = {
  /** Over units with an exact value, kept within the ends. Null when no unit has one. */
  estimate: number | null
  low: number | null
  high: number | null
  units: number
  exactUnits: number
}

/** Its ends hold for any values within their bounds, however skewed, so it may decide a verdict. */
export type MeanInterval = IntervalEnds & { method: 'chernoff' | 'betting' }

/** For display only: one rare extreme value that nobody saw yet makes it wrong. */
export type DescriptiveInterval = IntervalEnds & { method: 'student-t' }

/** Below this a t interval on costs or times says too little, so its ends stay unbounded. */
const STUDENT_MINIMUM_UNITS = 8

/**
 * How much of the most it could bet each account risks per unit, and its part of the money. The
 * full stake finds steady savings soonest; smaller ones survive noise. Fixed before any data.
 */
const STAKES = [
  { stake: 1, weight: 1 / 2 },
  { stake: 1 / 2, weight: 1 / 4 },
  { stake: 1 / 4, weight: 1 / 8 },
  { stake: 1 / 8, weight: 1 / 16 },
  { stake: 1 / 16, weight: 1 / 16 }
] as const

const BISECTION_STEPS = 80

const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length

/** Finds where `holds` turns false between `inside` (true) and `outside`, erring outside. */
function boundary(inside: number, outside: number, holds: (value: number) => boolean): number {
  let kept = inside
  let lost = outside
  for (let step = 0; step < BISECTION_STEPS; step += 1) {
    const middle = (kept + lost) / 2
    if (holds(middle)) {
      kept = middle
    } else {
      lost = middle
    }
  }
  return lost
}

function divergence(observed: number, assumed: number): number {
  const term = (left: number, right: number): number =>
    left === 0 ? 0 : right === 0 ? Infinity : left * Math.log(left / right)
  return term(observed, assumed) + term(1 - observed, 1 - assumed)
}

/** Chernoff-Hoeffding bound for the mean of independent values in 0..1. Exact at 0 and at 1. */
function shareBound(shares: readonly number[], tail: number, side: 'low' | 'high'): number {
  const observed = Math.min(1, Math.max(0, mean(shares)))
  const allowed = Math.log(1 / tail) / shares.length
  return boundary(
    observed,
    side === 'low' ? 0 : 1,
    (assumed) => divergence(observed, assumed) <= allowed
  )
}

/**
 * Lower end for the mean of independent values that never fall below `floor`. If the mean were
 * `assumed`, these bets would gain nothing on average, so by Markov's inequality they multiply the
 * money by `1 / tail` at most that often. No shape, ceiling or equal means needed.
 */
function bettingBound(values: readonly number[], floor: number, tail: number): number {
  const heights = values.map((value) => Math.max(0, value - floor))
  const center = mean(heights)
  const winnings = (assumed: number): number =>
    STAKES.reduce(
      (sum, { stake, weight }) =>
        sum +
        weight *
          Math.exp(
            heights.reduce(
              (growth, height) => growth + Math.log(1 - stake + (stake * height) / assumed),
              0
            )
          ),
      0
    )
  return center === 0
    ? floor
    : floor + boundary(center, 0, (assumed) => winnings(assumed) < 1 / tail)
}

function centralProbability(t: number, degrees: number): number {
  const angle = Math.atan(t / Math.sqrt(degrees))
  const cosine = Math.cos(angle)
  const isOdd = degrees % 2 === 1
  let term = isOdd ? cosine : 1
  let sum = degrees === 1 ? 0 : term
  for (let index = isOdd ? 3 : 2; index <= degrees - 2; index += 2) {
    term *= ((index - 1) / index) * cosine * cosine
    sum += term
  }
  const weighted = Math.sin(angle) * sum
  return isOdd ? (2 / Math.PI) * (angle + weighted) : weighted
}

function studentQuantile(tail: number, degrees: number): number {
  let outside = 1
  while (centralProbability(outside, degrees) < 1 - 2 * tail) {
    outside *= 2
  }
  return boundary(0, outside, (t) => centralProbability(t, degrees) < 1 - 2 * tail)
}

function studentBound(values: readonly number[], tail: number, sign: -1 | 1): number {
  const center = mean(values)
  const variance =
    values.reduce((sum, value) => sum + (value - center) ** 2, 0) / (values.length - 1)
  const spread = Math.sqrt(variance / values.length)
  return center + sign * studentQuantile(tail, values.length - 1) * spread
}

function requireTail(tail: number): void {
  if (!(tail > 0 && tail < 0.5)) {
    throw new RangeError('interval_tail_out_of_range')
  }
}

function assemble<Method extends string>(
  units: readonly UnitRange[],
  low: number | null,
  high: number | null,
  method: Method
): IntervalEnds & { method: Method } {
  const exact = units.flatMap((unit) =>
    unit.low !== null && unit.low === unit.high ? [unit.low] : []
  )
  const estimate =
    exact.length === 0 ? null : Math.min(high ?? Infinity, Math.max(low ?? -Infinity, mean(exact)))
  return { estimate, low, high, units: units.length, exactUnits: exact.length, method }
}

/** `tail` is the error allowed at each end. A missing value counts as anything the range permits. */
export function boundedMeanInterval(
  units: readonly UnitRange[],
  range: { min: number; max: number },
  tail: number
): MeanInterval {
  requireTail(tail)
  if (units.length === 0) {
    return assemble(units, null, null, 'chernoff')
  }
  const width = range.max - range.min
  const shares = (end: 'low' | 'high', missing: number): number[] =>
    units.map((unit) => ((unit[end] ?? missing) - range.min) / width)
  return assemble(
    units,
    range.min + width * shareBound(shares('low', range.min), tail, 'low'),
    range.min + width * shareBound(shares('high', range.max), tail, 'high'),
    'chernoff'
  )
}

/**
 * For paired differences of a metric whose range is `width` wide. Gains and losses are bounded
 * apart, so a run of ties still leaves room for losses nobody has seen yet.
 */
export function boundedDeltaInterval(
  units: readonly UnitRange[],
  width: number,
  tail: number
): MeanInterval {
  requireTail(tail)
  if (units.length === 0) {
    return assemble(units, null, null, 'chernoff')
  }
  const end = (side: 'low' | 'high', missing: number): number => {
    const deltas = units.map((unit) => unit[side] ?? missing)
    const gains = deltas.map((delta) => Math.max(0, delta) / width)
    const losses = deltas.map((delta) => Math.max(0, -delta) / width)
    const opposite = side === 'low' ? 'high' : 'low'
    return width * (shareBound(gains, tail / 2, side) - shareBound(losses, tail / 2, opposite))
  }
  return assemble(units, end('low', -width), end('high', width), 'chernoff')
}

/** Every unit's value at one end, or null when any is unknown. */
function knownEnds(units: readonly UnitRange[], side: 'low' | 'high'): number[] | null {
  const values = units.flatMap((unit) => unit[side] ?? [])
  return values.length === 0 || values.length < units.length ? null : values
}

/**
 * For costs and times, or paired differences of them. The low end needs a `min` and the high end a
 * `max`. An end stays open when its bound or any unit's value there is unknown, and both do when a
 * value lies outside, because then the bound was never real.
 */
export function bettingMeanInterval(
  units: readonly UnitRange[],
  { min, max }: ValueBounds,
  tail: number
): MeanInterval {
  requireTail(tail)
  // an average of values at a bound can miss it by a rounding error
  const slack = (bound: number): number => Math.abs(bound) * 1e-9
  const isBroken = units.some((unit) =>
    [unit.low, unit.high].some(
      (end) =>
        end !== null &&
        ((min !== null && end < min - slack(min)) || (max !== null && end > max + slack(max)))
    )
  )
  const lows = knownEnds(units, 'low')
  const highs = knownEnds(units, 'high')
  const flipped = highs?.map((value) => -value)
  return assemble(
    units,
    isBroken || !lows || min === null ? null : bettingBound(lows, min, tail),
    isBroken || !flipped || max === null ? null : -bettingBound(flipped, -max, tail),
    'betting'
  )
}

/** Assumes roughly normal means. The type keeps it out of every measurement and effect. */
export function descriptiveMeanInterval(
  units: readonly UnitRange[],
  tail: number
): DescriptiveInterval {
  requireTail(tail)
  const end = (side: 'low' | 'high'): number | null => {
    const values = knownEnds(units, side)
    return values === null || values.length < STUDENT_MINIMUM_UNITS
      ? null
      : studentBound(values, tail, side === 'low' ? -1 : 1)
  }
  return assemble(units, end('low'), end('high'), 'student-t')
}

/** `left - right` for two separate groups. Its error is the sum of the errors of both. */
export function independentDifference(left: MeanInterval, right: MeanInterval): MeanInterval {
  const subtract = (a: number | null, b: number | null): number | null =>
    a === null || b === null ? null : a - b
  return {
    estimate: subtract(left.estimate, right.estimate),
    low: subtract(left.low, right.high),
    high: subtract(left.high, right.low),
    units: Math.min(left.units, right.units),
    exactUnits: Math.min(left.exactUnits, right.exactUnits),
    method: left.method
  }
}

/**
 * Fewest units with no loss at all that can show a loss smaller than `tolerance`. Holds for shares
 * of a range and for amounts under a cap, with the range or the cap as `width`.
 */
export function unitsToRuleOutLoss(tolerance: number, width: number, tail: number): number {
  requireTail(tail)
  return tolerance <= 0
    ? Infinity
    : tolerance >= width
      ? 1
      : Math.ceil(Math.log(2 / tail) / -Math.log(1 - tolerance / width))
}

/**
 * Smallest saving that `units` show to be more than `tolerance` when every unit saves the same.
 * Uneven savings need more. Null when even the largest possible saving, `cap`, isn't enough.
 */
export function smallestShownSaving(
  units: number,
  cap: number,
  tolerance: number,
  tail: number
): number | null {
  requireTail(tail)
  const saving = (cap + tolerance) * (2 / tail) ** (1 / units) - cap
  return saving < cap ? saving : null
}

export function toMeasurement(
  interval: MeanInterval,
  unit: string,
  evidence: Measurement['evidence']
): Measurement {
  return {
    value: interval.estimate,
    unit,
    uncertainty: interval.estimate === null ? null : { low: interval.low, high: interval.high },
    samples: interval.units,
    reason: interval.estimate === null ? 'not_measured' : null,
    evidence
  }
}
