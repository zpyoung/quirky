// Where a native chat transcript shows a time and how it reads. A stamp marks a pause, not every
// turn: the first turn, a new local day, or a gap of 30 minutes since the previous known start.

import { NATIVE_CHAT_MESSAGE_TIME_FORMAT } from './native-chat-message-time'

export const NATIVE_CHAT_STAMP_GAP_MS = 30 * 60 * 1000

export type NativeChatTurnStart = { turnKey: string; at?: number | null }

export type NativeChatTimeStamp = { at: number; showDate: boolean }

/** Translation hooks a client supplies, so shared copy reads in the client's language. Run
 *  summaries take the same shape, which is why `plural` rides along. */
export type NativeChatTranscriptFormat = {
  translate: (key: string, fallback: string, values?: Record<string, string>) => string
  plural?: (count: number) => Intl.LDMLPluralRule
  /** IANA zone; absent means the runtime's own. */
  timeZone?: string
  /** BCP 47 locale; absent means the runtime's own. */
  locale?: string
}

const dayFormatters = new Map<string, Intl.DateTimeFormat | null>()

function dayFormatter(timeZone: string | undefined): Intl.DateTimeFormat | null {
  const id = timeZone ?? ''
  if (!dayFormatters.has(id)) {
    try {
      dayFormatters.set(
        id,
        new Intl.DateTimeFormat('en-CA', {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          ...(timeZone === undefined ? {} : { timeZone })
        })
      )
    } catch {
      // an unknown zone falls back to the runtime's own days
      dayFormatters.set(id, null)
    }
  }
  return dayFormatters.get(id) ?? null
}

/** The local calendar day `at` falls on, as a comparable string. */
export function nativeChatLocalDay(at: number, timeZone?: string): string {
  const formatter = dayFormatter(timeZone)
  if (formatter) {
    return formatter.format(at)
  }
  const date = new Date(at)
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
}

function knownTime(at: number | null | undefined): at is number {
  return typeof at === 'number' && Number.isFinite(at)
}

/**
 * Which turns draw a stamp, by turn key. Starts are compared in the order given, which is display
 * order; a turn with no known start gets none and is skipped when measuring the next gap. The
 * first known start and each change of local day include the date; otherwise a gap of at least
 * 30 minutes shows only the time.
 */
export function nativeChatTimeStamps(
  turnStarts: readonly NativeChatTurnStart[],
  { timeZone }: { timeZone?: string } = {}
): Map<string, NativeChatTimeStamp> {
  const stamps = new Map<string, NativeChatTimeStamp>()
  let previous: { at: number; day: string } | null = null
  for (const { turnKey, at } of turnStarts) {
    if (!knownTime(at)) {
      continue
    }
    const day = nativeChatLocalDay(at, timeZone)
    if (previous === null || day !== previous.day) {
      stamps.set(turnKey, { at, showDate: true })
    } else if (at - previous.at >= NATIVE_CHAT_STAMP_GAP_MS) {
      stamps.set(turnKey, { at, showDate: false })
    }
    previous = { at, day }
  }
  return stamps
}

function safeFormat(
  locale: string | undefined,
  options: Intl.DateTimeFormatOptions,
  timeZone: string | undefined
): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat(locale, {
      ...options,
      ...(timeZone === undefined ? {} : { timeZone })
    })
  } catch {
    return new Intl.DateTimeFormat(locale, options)
  }
}

/** A stamp's text: "3:31 PM", or "Dec 1 · 3:31 PM" with its date. */
export function formatNativeChatStamp(
  stamp: NativeChatTimeStamp,
  { translate, timeZone, locale }: NativeChatTranscriptFormat
): string {
  const time = safeFormat(locale, NATIVE_CHAT_MESSAGE_TIME_FORMAT, timeZone).format(stamp.at)
  if (!stamp.showDate) {
    return time
  }
  const date = safeFormat(locale, { month: 'short', day: 'numeric' }, timeZone).format(stamp.at)
  return translate('components.chat.stamp.dateTime', '{{date}} · {{time}}', { date, time })
}

/** A minimal `translate` for clients without a catalog: fills `{{name}}` from `values`. */
export function interpolateNativeChatCopy(
  _key: string,
  fallback: string,
  values: Record<string, string> = {}
): string {
  return fallback.replace(/\{\{(\w+)\}\}/g, (match, name: string) => values[name] ?? match)
}
