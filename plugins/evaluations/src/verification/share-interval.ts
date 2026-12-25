import type { Share } from '../reviews/review-scoring'

export type ShareEstimate = Share & {
  /** A 95% interval in percent, or null without a denominator. */
  interval: { low: number; high: number } | null
}

const Z = 1.96

/** Wilson's interval, which stays honest for small samples and for shares of none or all. */
export function estimateShare({ count, of }: Share): ShareEstimate {
  if (of === 0) {
    return { count, of, interval: null }
  }
  const rate = count / of
  const scale = 1 + Z ** 2 / of
  const middle = (rate + Z ** 2 / (2 * of)) / scale
  const reach = (Z / scale) * Math.sqrt((rate * (1 - rate)) / of + Z ** 2 / (4 * of ** 2))
  return {
    count,
    of,
    interval: {
      low: Math.round(Math.max(0, middle - reach) * 100),
      high: Math.round(Math.min(1, middle + reach) * 100)
    }
  }
}
