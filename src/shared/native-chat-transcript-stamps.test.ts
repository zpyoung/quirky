import { describe, expect, it } from 'vitest'
import {
  formatNativeChatStamp,
  interpolateNativeChatCopy,
  nativeChatTimeStamps
} from './native-chat-transcript-stamps'

const UTC = { timeZone: 'UTC' }
const at = (day: number, hour: number, minute: number): number =>
  Date.UTC(2026, 11, day, hour, minute)

describe('nativeChatTimeStamps', () => {
  it('stamps the first turn, a 40-minute pause and a new day, not a 9-minute gap (SC-3)', () => {
    const stamps = nativeChatTimeStamps(
      [
        { turnKey: 'a', at: at(1, 15, 31) },
        { turnKey: 'b', at: at(1, 15, 40) },
        { turnKey: 'c', at: at(1, 16, 20) },
        { turnKey: 'd', at: at(2, 0, 20) }
      ],
      UTC
    )
    expect([...stamps]).toEqual([
      ['a', { at: at(1, 15, 31), showDate: true }],
      ['c', { at: at(1, 16, 20), showDate: false }],
      ['d', { at: at(2, 0, 20), showDate: true }]
    ])
  })

  it('stamps a gap of exactly 30 minutes and not one a millisecond shorter', () => {
    const start = at(1, 9, 0)
    const stamps = nativeChatTimeStamps(
      [
        { turnKey: 'a', at: start },
        { turnKey: 'b', at: start + 30 * 60_000 - 1 },
        { turnKey: 'c', at: start + 60 * 60_000 - 1 }
      ],
      UTC
    )
    expect(stamps.has('b')).toBe(false)
    expect(stamps.get('c')).toEqual({ at: start + 60 * 60_000 - 1, showDate: false })
  })

  it('reads midnight in the supplied zone, not the runtime one', () => {
    const late = at(1, 23, 50)
    const early = at(2, 0, 5)
    const turns = [
      { turnKey: 'a', at: late },
      { turnKey: 'b', at: early }
    ]
    expect(nativeChatTimeStamps(turns, UTC).get('b')).toEqual({ at: early, showDate: true })
    // 18:50 and 19:05 on Dec 1 in New York: same day, a 15-minute gap
    expect(nativeChatTimeStamps(turns, { timeZone: 'America/New_York' }).has('b')).toBe(false)
  })

  it('skips missing times and measures the next gap from the last known start', () => {
    const stamps = nativeChatTimeStamps(
      [
        { turnKey: 'a', at: at(1, 9, 0) },
        { turnKey: 'b' },
        { turnKey: 'c', at: null },
        { turnKey: 'd', at: at(1, 9, 20) },
        { turnKey: 'e', at: Number.NaN }
      ],
      UTC
    )
    expect([...stamps.keys()]).toEqual(['a'])
  })

  it('dates the first known turn even when earlier turns have no time', () => {
    const stamps = nativeChatTimeStamps([{ turnKey: 'a' }, { turnKey: 'b', at: at(1, 9, 0) }], UTC)
    expect(stamps.get('b')).toEqual({ at: at(1, 9, 0), showDate: true })
  })

  it('never sorts by clock: a turn that reads earlier than the one before keeps its place', () => {
    const stamps = nativeChatTimeStamps(
      [
        { turnKey: 'a', at: at(1, 12, 0) },
        { turnKey: 'b', at: at(1, 9, 0) }
      ],
      UTC
    )
    expect([...stamps.keys()]).toEqual(['a'])
  })
})

describe('formatNativeChatStamp', () => {
  const format = { translate: interpolateNativeChatCopy, timeZone: 'UTC', locale: 'en-US' }
  // ICU separates the day period with a narrow no-break space
  const plain = (text: string): string => text.replace(/\s/g, ' ')

  it('reads the time alone after a pause and the date with it on a new day', () => {
    expect(plain(formatNativeChatStamp({ at: at(1, 16, 20), showDate: false }, format))).toBe(
      '4:20 PM'
    )
    expect(plain(formatNativeChatStamp({ at: at(2, 0, 20), showDate: true }, format))).toBe(
      'Dec 2 · 12:20 AM'
    )
  })

  it('joins date and time through the client translation', () => {
    const text = formatNativeChatStamp(
      { at: at(1, 15, 31), showDate: true },
      { ...format, translate: (_key, _fallback, values) => `${values?.time} (${values?.date})` }
    )
    expect(plain(text)).toBe('3:31 PM (Dec 1)')
  })
})
