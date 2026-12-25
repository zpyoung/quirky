/** What is known of one value. A null end is unknown, so unbounded. */
export type UnitRange = { low: number | null; high: number | null }

export const UNKNOWN_RANGE: UnitRange = { low: null, high: null }

export const exactRange = (value: number): UnitRange => ({ low: value, high: value })

export function sumOrNull(values: readonly (number | null)[]): number | null {
  return values.reduce<number | null>(
    (total, value) => (total === null || value === null ? null : total + value),
    0
  )
}

/** The total is only as known as its least known part. */
export function sumRanges(ranges: readonly UnitRange[]): UnitRange {
  return {
    low: sumOrNull(ranges.map(({ low }) => low)),
    high: sumOrNull(ranges.map(({ high }) => high))
  }
}

export function averageRange(ranges: readonly UnitRange[]): UnitRange {
  const { low, high } = sumRanges(ranges)
  return {
    low: low === null ? null : low / ranges.length,
    high: high === null ? null : high / ranges.length
  }
}

export function subtractRanges(left: UnitRange, right: UnitRange): UnitRange {
  return {
    low: left.low === null || right.high === null ? null : left.low - right.high,
    high: left.high === null || right.low === null ? null : left.high - right.low
  }
}

/** One value per issue family, so repeats and sibling cases add precision but no independence. */
export function familyUnits(
  entries: readonly { familyId: string; range: UnitRange }[]
): UnitRange[] {
  return [...Map.groupBy(entries, ({ familyId }) => familyId).values()].map((family) =>
    averageRange(family.map(({ range }) => range))
  )
}
