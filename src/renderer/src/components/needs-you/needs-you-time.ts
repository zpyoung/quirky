import { useEffect, useState } from 'react'
import { translate } from '@/i18n/i18n'

const SECOND_MS = 1_000
const MINUTE_MS = 60 * SECOND_MS
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/** The wait-time column's compact reading: `40s`, `14m`, `3h`, `2d`. */
export function formatWaitTime(elapsedMs: number): string {
  const elapsed = Math.max(0, elapsedMs)
  if (elapsed < MINUTE_MS) {
    return translate('components.needsYou.wait.seconds', '{{count}}s', {
      count: Math.floor(elapsed / SECOND_MS)
    })
  }
  if (elapsed < HOUR_MS) {
    return translate('components.needsYou.wait.minutes', '{{count}}m', {
      count: Math.floor(elapsed / MINUTE_MS)
    })
  }
  if (elapsed < DAY_MS) {
    return translate('components.needsYou.wait.hours', '{{count}}h', {
      count: Math.floor(elapsed / HOUR_MS)
    })
  }
  return translate('components.needsYou.wait.days', '{{count}}d', {
    count: Math.floor(elapsed / DAY_MS)
  })
}

/** How long ago, in words, for a banner or the empty state: "12 minutes ago". */
export function formatElapsedAgo(elapsedMs: number): string {
  const elapsed = Math.max(0, elapsedMs)
  if (elapsed < MINUTE_MS) {
    return translate('components.needsYou.ago.justNow', 'just now')
  }
  if (elapsed < HOUR_MS) {
    return translate('components.needsYou.ago.minutes', '{{count}}m ago', {
      count: Math.floor(elapsed / MINUTE_MS)
    })
  }
  if (elapsed < DAY_MS) {
    return translate('components.needsYou.ago.hours', '{{count}}h ago', {
      count: Math.floor(elapsed / HOUR_MS)
    })
  }
  return translate('components.needsYou.ago.days', '{{count}}d ago', {
    count: Math.floor(elapsed / DAY_MS)
  })
}

/** The current time, refreshed on an interval so wait times keep counting while the panel is open. */
export function useNow(intervalMs = 15_000): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
  return now
}

/** Start of the local day containing `at`, for grouping Recent rows by day. */
export function startOfLocalDay(at: number): number {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}
