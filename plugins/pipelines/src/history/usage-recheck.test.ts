import type { AgentUsageSample, Context } from '@quirky/plugin-sdk'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { PROJECT, recordedRuns, RUN, usageSample, type RecordedRuns } from './recorded-run-fixture'
import { recheckProjectUsage, usageCheckedAt } from './usage-recheck'

let recorded: RecordedRuns
let feed: AgentUsageSample[]
beforeEach(() => {
  recorded = recordedRuns()
  feed = [
    usageSample('1000', 1),
    usageSample('2000', 1, {
      sampleId: 'usage_2',
      cursor: 'usage_2',
      sessionId: 'session_elsewhere',
      capturedAt: Date.now()
    })
  ]
})
afterEach(() => {
  recorded.store.close()
})

/** Pages the feed one sample at a time, by the host's own cursor rules. */
const agentUsage: Context['agentUsage'] = {
  async changes({ cursor }) {
    const offset = cursor === undefined ? 0 : feed.findIndex((item) => item.cursor === cursor) + 1
    if (cursor !== undefined && offset === 0) {
      throw new Error('cursor_expired')
    }
    const items = feed.slice(offset, offset + 1)
    return { items, cursor: offset + 1 < feed.length ? (items.at(-1)?.cursor ?? null) : null }
  },
  session: async ({ sessionId }) => ({ sessionId, samples: [], coverage: 'unavailable' })
}
const recheck = (now?: number) =>
  recheckProjectUsage({ agentUsage }, recorded.store, recorded.history, PROJECT, now)
const micros = () => recorded.history.getRunDetail(PROJECT, RUN)?.run.cost.micros

it('finds a correction to a sample that every reader has already passed', async () => {
  await recheck()
  await recheck()
  expect(micros()).toBe('1000')
  feed[0] = usageSample('9000', 2)
  await recheck(1234)
  expect(micros()).toBe('9000')
  expect(usageCheckedAt(recorded.store, PROJECT)).toBe(1234)
})

it('starts over when the host no longer has the sample it stopped at', async () => {
  await recheck()
  feed = [usageSample('7000', 1, { sampleId: 'usage_3', cursor: 'usage_3' })]
  await recheck()
  expect(micros()).toBe('1000')
  await recheck()
  expect(micros()).toBe('7000')
})
