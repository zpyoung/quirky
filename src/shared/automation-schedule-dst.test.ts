import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  latestAutomationOccurrenceAtOrBefore,
  nextAutomationOccurrenceAfter
} from './automation-schedule-occurrences'

afterEach(() => vi.unstubAllEnvs())

describe('automation calendar days across DST', () => {
  it.each([
    {
      timezone: 'America/New_York',
      now: '2026-03-09T00:30:00-04:00',
      expected: '2026-03-08T23:30:00-04:00'
    },
    {
      timezone: 'Australia/Lord_Howe',
      now: '2026-10-05T00:15:00+11:00',
      expected: '2026-10-04T23:30:00+11:00'
    }
  ])(
    'finds the previous calendar day after spring-forward in $timezone',
    ({ timezone, now, expected }) => {
      vi.stubEnv('TZ', timezone)
      // Precondition: the stub took and the offset changed in the preceding two days.
      expect(new Date(now).getTimezoneOffset()).not.toBe(
        new Date(Date.parse(now) - 2 * 24 * 60 * 60 * 1000).getTimezoneOffset()
      )
      for (const rrule of [
        'FREQ=DAILY;BYHOUR=23;BYMINUTE=30',
        'FREQ=WEEKLY;BYDAY=SU;BYHOUR=23;BYMINUTE=30'
      ]) {
        expect(
          latestAutomationOccurrenceAtOrBefore(
            rrule,
            Date.parse('2026-01-01T00:00:00Z'),
            Date.parse(now)
          )
        ).toBe(Date.parse(expected))
      }
    }
  )
})

describe('a schedule saved in a zone other than the host’s', () => {
  it.each([
    {
      name: 'daily across spring-forward',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      timezone: 'America/New_York',
      runs: ['2026-03-07T09:00:00-05:00', '2026-03-08T09:00:00-04:00', '2026-03-09T09:00:00-04:00']
    },
    {
      name: 'a skipped time, the gap’s length later',
      rrule: '30 2 * * *',
      timezone: 'America/New_York',
      runs: ['2026-03-07T02:30:00-05:00', '2026-03-08T03:30:00-04:00', '2026-03-09T02:30:00-04:00']
    },
    {
      name: 'a repeated time, once on its first pass',
      rrule: '30 1 * * *',
      timezone: 'America/New_York',
      runs: ['2026-10-31T01:30:00-04:00', '2026-11-01T01:30:00-04:00', '2026-11-02T01:30:00-05:00']
    },
    {
      name: 'a stepped cron on both passes of a repeated hour',
      rrule: '*/30 1 * * *',
      timezone: 'America/New_York',
      runs: [
        '2026-11-01T01:00:00-04:00',
        '2026-11-01T01:30:00-04:00',
        '2026-11-01T01:00:00-05:00',
        '2026-11-01T01:30:00-05:00',
        '2026-11-02T01:00:00-05:00'
      ]
    },
    {
      name: 'a weekday that is still the day before on the host',
      rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0',
      timezone: 'Pacific/Auckland',
      runs: ['2026-09-21T09:00:00+12:00', '2026-09-28T09:00:00+13:00']
    },
    {
      name: 'hourly in a half-hour zone',
      rrule: 'FREQ=HOURLY;BYMINUTE=0',
      timezone: 'Asia/Kolkata',
      runs: ['2026-05-13T09:00:00+05:30', '2026-05-13T10:00:00+05:30']
    }
  ])('runs $name', ({ rrule, timezone, runs }) => {
    vi.stubEnv('TZ', 'UTC')
    const dtstart = Date.parse('2026-01-01T00:00:00Z')
    const times = runs.map((run) => Date.parse(run))
    for (const [index, time] of times.entries()) {
      expect(latestAutomationOccurrenceAtOrBefore(rrule, dtstart, time, timezone)).toBe(time)
      if (index > 0) {
        const previous = times[index - 1]!
        expect(nextAutomationOccurrenceAfter(rrule, dtstart, previous, timezone)).toBe(time)
        expect(latestAutomationOccurrenceAtOrBefore(rrule, dtstart, time - 1, timezone)).toBe(
          previous
        )
      }
    }
  })

  it('runs on the host’s clock when the saved zone is unknown', () => {
    vi.stubEnv('TZ', 'UTC')
    const midnight = Date.parse('2026-05-13T00:00:00Z')
    expect(nextAutomationOccurrenceAfter('0 9 * * *', midnight, midnight, 'Mars/Olympus')).toBe(
      Date.parse('2026-05-13T09:00:00Z')
    )
  })
})
