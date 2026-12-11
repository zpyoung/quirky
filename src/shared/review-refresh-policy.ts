import type { HostedReviewState } from './hosted-review'
import type { CheckStatus } from './github/pull-request-types'

export const REVIEW_REFRESH_COOLDOWN_MS = 10_000
export const CLOSED_REVIEW_REFRESH_INTERVAL_MS = 15 * 60_000
export const REVIEW_REFRESH_FLOORS = [0, 5, 15] as const
export type ReviewRefreshFloorMinutes = (typeof REVIEW_REFRESH_FLOORS)[number]

export function normalizeReviewRefreshFloor(value: unknown): ReviewRefreshFloorMinutes {
  return value === 5 || value === 15 ? value : 0
}

export function reviewRefreshFloorMs(minutes: unknown): number {
  return normalizeReviewRefreshFloor(minutes) * 60_000
}

export function reviewRefreshIntervalMs(input: {
  state?: HostedReviewState | null
  checksStatus?: CheckStatus | null
  hasReview?: boolean | null
  selected?: boolean
  floorMinutes?: ReviewRefreshFloorMinutes
}): number | null {
  const floor = reviewRefreshFloorMs(input.floorMinutes)
  if (input.hasReview === false) {
    return Math.max(floor, input.selected ? 60_000 : 15 * 60_000)
  }
  if (input.state === 'merged') {
    // Neutral means completed checks or no checks in the hosted-review contract.
    return input.checksStatus == null || input.checksStatus === 'pending'
      ? Math.max(floor, 60_000)
      : null
  }
  if (input.state === 'closed') {
    return Math.max(floor, CLOSED_REVIEW_REFRESH_INTERVAL_MS)
  }
  return Math.max(floor, input.selected ? 60_000 : 120_000)
}
