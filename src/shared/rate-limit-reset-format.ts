// keep the desktop tooltip and mobile account countdowns in sync without platform imports.
const MINUTE_MS = 60_000
const MINUTES_PER_HOUR = 60
const HOURS_PER_DAY = 24
const HOUR_MS = MINUTES_PER_HOUR * MINUTE_MS
const DAY_MS = HOURS_PER_DAY * HOUR_MS

function appendRemainder(duration: string, remainder: number, unit: string): string {
  return remainder > 0 ? `${duration} ${remainder}${unit}` : duration
}

/** Floors a duration in milliseconds to compact units. Non-positive durations read "now". */
export function formatResetDuration(ms: number): string {
  if (ms <= 0) {
    return 'now'
  }
  const minutes = Math.floor(ms / MINUTE_MS)
  if (minutes < MINUTES_PER_HOUR) {
    return `${minutes}m`
  }
  const hours = Math.floor(minutes / MINUTES_PER_HOUR)
  if (hours >= HOURS_PER_DAY) {
    const days = Math.floor(hours / HOURS_PER_DAY)
    return appendRemainder(`${days}d`, hours % HOURS_PER_DAY, 'h')
  }
  return appendRemainder(`${hours}h`, minutes % MINUTES_PER_HOUR, 'm')
}

/** Formats the time until reset in milliseconds as a status label. */
export function formatResetCountdown(ms: number): string {
  const duration = formatResetDuration(ms)
  return duration === 'now' ? 'Resets now' : `Resets in ${duration}`
}

/**
 * Delay (ms) until the soonest reset countdown label would change, or null when
 * no future reset needs a tick. Because labels are floored to minutes (or hours
 * past a day), a countdown clock only needs to wake just after the next unit
 * boundary, so callers can schedule a single timeout instead of polling.
 */
export function getResetCountdownNextTickDelay(
  now: number,
  resetTimes: readonly number[]
): number | null {
  let soonest: number | null = null
  for (const resetTime of resetTimes) {
    if (!Number.isFinite(resetTime) || resetTime <= now) {
      continue
    }
    const remaining = resetTime - now
    const unit = remaining >= DAY_MS ? HOUR_MS : MINUTE_MS
    // The label flips one millisecond after the remaining time reaches a unit boundary.
    soonest = Math.min(soonest ?? Infinity, (remaining % unit) + 1)
  }
  return soonest
}
