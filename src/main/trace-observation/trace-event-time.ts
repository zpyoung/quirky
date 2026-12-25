import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'

const CLOCK_SKEW_MS = 5 * 60_000

/** A producer can queue what it saw before consent, and an offline erase has no tombstones yet. */
export function staleReason(
  event: TrajectoryEvent,
  { erasedThrough, openedAt }: { erasedThrough: number | null; openedAt: number },
  now: number
): 'erased' | 'before_consent' | 'time_unproven' | null {
  const observedAt = typeof event.observedAt === 'string' ? Date.parse(event.observedAt) : null
  if (observedAt === null || observedAt > now + CLOCK_SKEW_MS) {
    return 'time_unproven'
  }
  if (erasedThrough !== null && observedAt <= erasedThrough) {
    return 'erased'
  }
  return observedAt < openedAt ? 'before_consent' : null
}
