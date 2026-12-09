import type { AutomationSchedulePreset } from './automations-types'
import {
  parseSchedule,
  type ParsedCron,
  type ParsedRrule,
  type ParsedSchedule
} from './automation-schedule-parsing'
import {
  addLocalDays,
  cronDateMatches,
  cronMatches,
  floorToMinute,
  startOfLocalDay
} from './automation-cron-occurrence'

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS
// Why: valid cron expressions like Feb 29 can have an 8-year gap across non-leap centuries.
const CRON_SCAN_DAYS = 9 * 366
const CRON_SCAN_MINUTES = CRON_SCAN_DAYS * 24 * 60
const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const
function atLocalTime(dayMs: number, hour: number, minute: number): number {
  const date = new Date(dayMs)
  date.setHours(hour, minute, 0, 0)
  return date.getTime()
}

function dayMatches(rule: ParsedRrule, timestamp: number): boolean {
  if (rule.freq === 'DAILY') {
    return true
  }
  const code = DAY_CODES[new Date(timestamp).getDay()]
  return rule.byDay.includes(code)
}

/** The nearest time after `anchor` (direction 1) or at or before it (-1) that `timesOn` names. */
function scanDayCandidates(
  anchor: number,
  direction: 1 | -1,
  days: number,
  timesOn: (day: number) => number[]
): number | null {
  let day = startOfLocalDay(anchor)
  for (let i = 0; i < days; i += 1) {
    let nearest: number | null = null
    for (const candidate of timesOn(day)) {
      const inRange = direction === 1 ? candidate > anchor : candidate <= anchor
      if (inRange && (nearest === null || (candidate - nearest) * direction < 0)) {
        nearest = candidate
      }
    }
    if (nearest !== null) {
      return nearest
    }
    day = addLocalDays(day, direction)
  }
  return null
}

function rruleTimesOn(rule: ParsedRrule, day: number): number[] {
  const candidate = atLocalTime(day, rule.byHour, rule.byMinute)
  return dayMatches(rule, candidate) ? [candidate] : []
}

// Why: a fixed time resolves as an RRULE time does (RFC 5545): a fall-back repeat fires once, on
// its first pass, and a time spring-forward skips fires the gap's length later.
function fixedCronTimesOn(rule: ParsedCron, day: number): number[] {
  if (!cronDateMatches(rule, day)) {
    return []
  }
  const times: number[] = []
  for (const hour of rule.hours) {
    for (const minute of rule.minutes) {
      times.push(atLocalTime(day, hour, minute))
    }
  }
  return times
}

function timesOnDay(rule: ParsedSchedule): (day: number) => number[] {
  return rule.kind === 'cron'
    ? (day) => fixedCronTimesOn(rule, day)
    : (day) => rruleTimesOn(rule, day)
}

function hourlyMatches(rule: ParsedRrule, timestamp: number): boolean {
  return new Date(timestamp).getMinutes() === rule.byMinute
}

// Why: walk absolute minutes; recomposing local fields can't address the second pass of a fall-back hour.
function nextMatchingMinute(
  dtstart: number,
  after: number,
  matches: (timestamp: number) => boolean
): number {
  let candidate = floorToMinute(Math.max(dtstart, after))
  if (candidate <= after || candidate < dtstart) {
    candidate += MINUTE_MS
  }
  for (let i = 0; i < CRON_SCAN_MINUTES; i += 1) {
    if (matches(candidate)) {
      return candidate
    }
    candidate += MINUTE_MS
  }
  throw new Error('Unable to compute next automation run.')
}

function latestMatchingMinute(
  dtstart: number,
  now: number,
  matches: (timestamp: number) => boolean
): number | null {
  let candidate = floorToMinute(now)
  for (let i = 0; i < CRON_SCAN_MINUTES && candidate >= dtstart; i += 1) {
    if (matches(candidate)) {
      return candidate
    }
    candidate -= MINUTE_MS
  }
  return null
}

export function buildAutomationRrule(args: {
  preset: Exclude<AutomationSchedulePreset, 'custom'>
  hour: number
  minute: number
  dayOfWeek?: number
}): string {
  const hour = Math.max(0, Math.min(23, Math.floor(args.hour)))
  const minute = Math.max(0, Math.min(59, Math.floor(args.minute)))
  if (args.preset === 'hourly') {
    return `FREQ=HOURLY;BYMINUTE=${minute}`
  }
  if (args.preset === 'weekdays') {
    return `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=${hour};BYMINUTE=${minute}`
  }
  if (args.preset === 'weekly') {
    const day = DAY_CODES[Math.max(0, Math.min(6, Math.floor(args.dayOfWeek ?? 1)))]
    return `FREQ=WEEKLY;BYDAY=${day};BYHOUR=${hour};BYMINUTE=${minute}`
  }
  return `FREQ=DAILY;BYHOUR=${hour};BYMINUTE=${minute}`
}

export function buildAutomationCronSchedule(args: {
  preset: Exclude<AutomationSchedulePreset, 'custom'>
  hour: number
  minute: number
  dayOfWeek?: number
}): string {
  const hour = Math.max(0, Math.min(23, Math.floor(args.hour)))
  const minute = Math.max(0, Math.min(59, Math.floor(args.minute)))
  if (args.preset === 'hourly') {
    return `${minute} * * * *`
  }
  if (args.preset === 'weekdays') {
    return `${minute} ${hour} * * 1-5`
  }
  if (args.preset === 'weekly') {
    const day = Math.max(0, Math.min(6, Math.floor(args.dayOfWeek ?? 1)))
    return `${minute} ${hour} * * ${day}`
  }
  return `${minute} ${hour} * * *`
}

export function nextAutomationOccurrenceAfter(
  rrule: string,
  dtstart: number,
  after: number
): number {
  const rule = parseSchedule(rrule)
  if (rule.kind === 'cron' && !rule.fixedTime) {
    return nextMatchingMinute(dtstart, after, (candidate) => cronMatches(rule, candidate))
  }
  if (rule.kind === 'rrule' && rule.freq === 'HOURLY') {
    return nextMatchingMinute(dtstart, after, (candidate) => hourlyMatches(rule, candidate))
  }
  const candidate = scanDayCandidates(
    Math.max(dtstart - 1, after),
    1,
    CRON_SCAN_DAYS,
    timesOnDay(rule)
  )
  if (candidate === null) {
    throw new Error('Unable to compute next automation run.')
  }
  return candidate
}

export function latestAutomationOccurrenceAtOrBefore(
  rrule: string,
  dtstart: number,
  now: number
): number | null {
  if (now < dtstart) {
    return null
  }
  const rule = parseSchedule(rrule)
  if (rule.kind === 'cron' && !rule.fixedTime) {
    return latestMatchingMinute(dtstart, now, (candidate) => cronMatches(rule, candidate))
  }
  if (rule.kind === 'rrule' && rule.freq === 'HOURLY') {
    return latestMatchingMinute(dtstart, now, (candidate) => hourlyMatches(rule, candidate))
  }
  // Back to dtstart and no further; the two spare days cover partial ends and short DST days.
  const days = Math.min(CRON_SCAN_DAYS, Math.ceil((now - dtstart) / DAY_MS) + 2)
  const candidate = scanDayCandidates(now, -1, days, timesOnDay(rule))
  return candidate !== null && candidate >= dtstart ? candidate : null
}
