import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'

const DAY_MS = 86_400_000
const DATE_AND_TIME: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }

/** A time of day, with its date once it is a day or more from now. */
export function loopTimeText(at: number): string {
  return Math.abs(at - Date.now()) < DAY_MS
    ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : uiDateTimeFormat(DATE_AND_TIME).format(at)
}
