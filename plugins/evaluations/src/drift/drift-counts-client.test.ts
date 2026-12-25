import { expect, it } from 'vitest'
import { readDriftCounts } from './drift-counts-client'

const COUNTS = {
  status: 'ok',
  detector: 'run-rules@1',
  asOfMs: 1_790_000_000_000,
  complete: true,
  rules: 6,
  true: 1,
  disputed: 0,
  missed: 1,
  unknown: 3
}
const read = (result: Record<string, unknown>) =>
  readDriftCounts({ send: async () => ({ available: true, result }) }, 'project:shop')

it('passes on the numbers of a complete answer', async () => {
  expect(await read(COUNTS)).toEqual(COUNTS)
})

it.each([
  ['names a requirement', { requirementId: 'R1' }],
  ['has text for a number', { true: 'sendAgentPrompt' }],
  ['has free text as its detector', { detector: '/Users/me/shop' }],
  ['counts more rules than there are', { unknown: 5 }],
  ['lacks a number', { missed: undefined }]
])('takes nothing from an answer that %s', async (_name, change) => {
  expect(await read({ ...COUNTS, ...change })).toBeNull()
})

it('takes no numbers when Code Intelligence says that it can’t count', async () => {
  expect(await read({ status: 'unavailable', reason: 'requirements_unavailable' })).toBeNull()
})
