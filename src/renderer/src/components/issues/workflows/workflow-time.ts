import { translate } from '@/i18n/i18n'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/** A span as "12 d 20 h", "3 h 5 min" or "under a minute", for waits and run durations. */
export function formatWorkflowSpan(ms: number): string {
  const span = Math.max(0, ms)
  const days = Math.floor(span / DAY_MS)
  const hours = Math.floor((span % DAY_MS) / HOUR_MS)
  const minutes = Math.floor((span % HOUR_MS) / MINUTE_MS)
  if (days > 0) {
    return translate('issues.workflows.time.daysHours', '{{days}} d {{hours}} h', { days, hours })
  }
  if (hours > 0) {
    return translate('issues.workflows.time.hoursMinutes', '{{hours}} h {{minutes}} min', {
      hours,
      minutes
    })
  }
  if (minutes > 0) {
    return translate('issues.workflows.time.minutes', '{{minutes}} min', { minutes })
  }
  return translate('issues.workflows.time.underMinute', 'under a minute')
}

/** What is left until `until`, or null once it has passed. */
export function formatWorkflowTimeLeft(until: number, now: number): string | null {
  return until > now
    ? translate('issues.workflows.time.left', '{{span}} left', {
        span: formatWorkflowSpan(until - now)
      })
    : null
}
