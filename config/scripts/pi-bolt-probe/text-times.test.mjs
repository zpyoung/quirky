import { expect, it } from 'vitest'
import { textWithoutTimes } from '../../../plugins/pi-bolt/src/extension/text-times'

const same = (before, after) => textWithoutTimes(before) === textWithoutTimes(after)

it.each([
  ['2026-12-25T09:59:59.123Z', '2027-01-02T10:00:00+01:00'],
  ['Today is Friday, December 25, 2026.', 'Today is Saturday, January 2, 2027.'],
  ['25.12.2026, 9:05', '2.1.2027, 23:59'],
  ['12/25/26 at 9:05 AM', '1/2/27 at 11:59 p.m.'],
  ['on 25 Dec', 'on 2nd Jan'],
  ['now=1798203096', 'now=1798203096833']
])('takes “%s” and “%s” for the same text at another time', (before, after) => {
  expect(same(before, after)).toBe(true)
})

it.each([
  ['Pi-Bolt 1.7.20', 'Pi-Bolt 1.7.21'],
  ['at most 100 lines', 'at most 200 lines'],
  ['port 8080', 'port 8081'],
  ['You may edit files. 2026-12-25', 'You may not edit files. 2026-12-26']
])('tells “%s” from “%s”', (before, after) => {
  expect(same(before, after)).toBe(false)
})
