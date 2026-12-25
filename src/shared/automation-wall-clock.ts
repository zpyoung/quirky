import { isKnownTimeZone } from './automation-timezone'

const DAY_MS = 24 * 60 * 60 * 1000
// Why: covers one full schedule scan (about nine years of days) while bounding a long-lived server.
const MAX_CACHED_DAYS = 4096

export type ZoneClock = { offsetAt: (timestamp: number) => number }

const zoneClocks = new Map<string, ZoneClock>()

function createZoneClock(timeZone: string): ZoneClock {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric'
  })
  const readOffset = (timestamp: number): number => {
    const parts = format.formatToParts(timestamp)
    const field = (type: Intl.DateTimeFormatPartTypes): number =>
      Number(parts.find((part) => part.type === type)?.value)
    return (
      Date.UTC(
        field('year'),
        field('month') - 1,
        field('day'),
        field('hour'),
        field('minute'),
        field('second')
      ) -
      Math.floor(timestamp / 1000) * 1000
    )
  }
  const offsetByDay = new Map<number, number>()
  const offsetAtDayStart = (day: number): number => {
    let offset = offsetByDay.get(day)
    if (offset === undefined) {
      if (offsetByDay.size >= MAX_CACHED_DAYS) {
        offsetByDay.clear()
      }
      offset = readOffset(day * DAY_MS)
      offsetByDay.set(day, offset)
    }
    return offset
  }
  return {
    // Why: minute scans cover years, so Intl is asked per minute only on a day the offset changes.
    offsetAt: (timestamp) => {
      const day = Math.floor(timestamp / DAY_MS)
      const offset = offsetAtDayStart(day)
      return offset === offsetAtDayStart(day + 1) ? offset : readOffset(timestamp)
    }
  }
}

/** The clock of a schedule's zone; undefined means the host's own, which unknown zones also use. */
export function zoneClockFor(timeZone: string | undefined): ZoneClock | undefined {
  if (!timeZone || timeZone === Intl.DateTimeFormat().resolvedOptions().timeZone) {
    return undefined
  }
  let clock = zoneClocks.get(timeZone)
  if (!clock && isKnownTimeZone(timeZone)) {
    clock = createZoneClock(timeZone)
    zoneClocks.set(timeZone, clock)
  }
  return clock
}

/** A Date whose UTC fields read as the wall clock at `timestamp`. */
export function wallDateAt(timestamp: number, zone?: ZoneClock): Date {
  return new Date(
    timestamp +
      (zone ? zone.offsetAt(timestamp) : -new Date(timestamp).getTimezoneOffset() * 60_000)
  )
}

/**
 * The instant a wall clock reads `wall`, as Date resolves local times: a repeated time is its first
 * pass, and a skipped one lands the gap's length later.
 */
export function instantOfWallDate(wall: Date, zone?: ZoneClock): number {
  if (!zone) {
    return new Date(
      wall.getUTCFullYear(),
      wall.getUTCMonth(),
      wall.getUTCDate(),
      wall.getUTCHours(),
      wall.getUTCMinutes()
    ).getTime()
  }
  const wallMs = wall.getTime()
  const offsetBefore = zone.offsetAt(wallMs - DAY_MS)
  const early = wallMs - offsetBefore
  if (zone.offsetAt(early) === offsetBefore) {
    return early
  }
  const offsetAfter = zone.offsetAt(wallMs + DAY_MS)
  const late = wallMs - offsetAfter
  return zone.offsetAt(late) === offsetAfter ? late : early
}
