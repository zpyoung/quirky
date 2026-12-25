import type { ParsedCron } from './automation-schedule-parsing'
import { instantOfWallDate, wallDateAt, type ZoneClock } from './automation-wall-clock'

const CRON_SCAN_DAYS = 9 * 366

export function startOfLocalDay(timestamp: number, zone?: ZoneClock): number {
  const date = wallDateAt(timestamp, zone)
  date.setUTCHours(0, 0, 0, 0)
  return instantOfWallDate(date, zone)
}

// Why: calendar steps, not 24h ones; DST days are not 24 hours long.
export function addLocalDays(day: number, days: number, zone?: ZoneClock): number {
  const date = wallDateAt(day, zone)
  date.setUTCDate(date.getUTCDate() + days)
  date.setUTCHours(0, 0, 0, 0)
  return instantOfWallDate(date, zone)
}

// Why: local-field recomposition resolves a repeated fall-back minute to the earlier offset.
export function floorToMinute(timestamp: number): number {
  return Math.floor(timestamp / 60_000) * 60_000
}

export function cronMatches(rule: ParsedCron, timestamp: number, zone?: ZoneClock): boolean {
  if (!cronDateMatches(rule, timestamp, zone)) {
    return false
  }
  const date = wallDateAt(timestamp, zone)
  return rule.hours.has(date.getUTCHours()) && rule.minutes.has(date.getUTCMinutes())
}

export function cronDateMatches(rule: ParsedCron, timestamp: number, zone?: ZoneClock): boolean {
  const date = wallDateAt(timestamp, zone)
  if (!rule.months.has(date.getUTCMonth() + 1)) {
    return false
  }
  const dayOfMonthMatches = rule.daysOfMonth.has(date.getUTCDate())
  const dayOfWeekMatches = rule.daysOfWeek.has(date.getUTCDay())
  // Dialect rule; the flags are lexical (`isCronFieldRestricted`), not set sizes.
  if (rule.dayOfMonthRestricted && rule.dayOfWeekRestricted) {
    return dayOfMonthMatches || dayOfWeekMatches
  }
  return dayOfMonthMatches && dayOfWeekMatches
}

export function cronHasPossibleOccurrence(rule: ParsedCron, anchor: number): boolean {
  let day = startOfLocalDay(anchor)
  for (let i = 0; i < CRON_SCAN_DAYS; i += 1) {
    if (cronDateMatches(rule, day)) {
      return true
    }
    day = addLocalDays(day, 1)
  }
  return false
}
