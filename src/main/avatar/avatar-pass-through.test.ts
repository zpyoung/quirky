import { describe, expect, it } from 'vitest'
import { AvatarDatabase } from './avatar-database'
import { AvatarLogStore } from './avatar-log-store'
import { AvatarPassThrough, weekStartUtc } from './avatar-pass-through'

const DAY = 24 * 60 * 60 * 1000
// Wednesday 2026-12-09 12:00 UTC
const NOW = Date.UTC(2026, 11, 9, 12)

function fixture(now = NOW) {
  const database = new AvatarDatabase(':memory:')
  let clock = now
  const log = new AvatarLogStore(database, () => clock)
  const at = (time: number, append: () => void) => {
    clock = time
    append()
    clock = now
  }
  const passed = (time: number, itemIds: string[]) =>
    at(time, () => log.append({ kind: 'passed', target: null, body: { batchId: 'b', itemIds } }))
  const settled = (time: number) =>
    at(time, () =>
      log.append({ kind: 'settled-for-you', target: null, body: { itemId: 'i', ruleId: 'r' } })
    )
  return { database, passed, settled, passThrough: new AvatarPassThrough(database, () => clock) }
}

describe('AvatarPassThrough', () => {
  it('starts weeks on Monday UTC', () => {
    expect(new Date(weekStartUtc(NOW)).toISOString()).toBe('2026-12-07T00:00:00.000Z')
    expect(weekStartUtc(Date.UTC(2026, 11, 7))).toBe(Date.UTC(2026, 11, 7))
  })

  it('counts passed items and settled rows per week, with a null share for an empty week', () => {
    const { passed, settled, passThrough } = fixture()
    passed(NOW - DAY, ['a', 'b', 'c'])
    settled(NOW - DAY)
    // the Sunday before this week belongs to last week
    settled(Date.UTC(2026, 11, 6, 23))

    expect(passThrough.weekly(3)).toEqual([
      { weekStart: '2026-11-23', passed: 0, settled: 0, share: null },
      { weekStart: '2026-11-30', passed: 0, settled: 1, share: 0 },
      { weekStart: '2026-12-07', passed: 3, settled: 1, share: 0.75 }
    ])
  })

  it('records the baseline over the two complete weeks before now, once', () => {
    const { database, passed, settled, passThrough } = fixture()
    passed(NOW - 3 * DAY, ['a'])
    settled(NOW - 10 * DAY)
    // inside this week, so outside the baseline
    passed(NOW - DAY, ['b', 'c'])

    expect(passThrough.recordBaselineOnce()).toEqual({
      weeks: 2,
      passed: 1,
      settled: 1,
      share: 0.5,
      recordedAt: NOW
    })

    const later = new AvatarPassThrough(database, () => NOW + 30 * DAY)
    expect(later.recordBaselineOnce()?.recordedAt).toBe(NOW)
  })

  it('has no baseline before one is recorded', () => {
    expect(fixture().passThrough.baseline()).toBeNull()
  })
})
