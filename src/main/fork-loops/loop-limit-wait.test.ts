import { afterEach, expect, it, vi } from 'vitest'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL,
  PASS,
  type Harness
} from './loop-driver.test-support'

afterEach(closeHarnessDatabases)

const RESETS_AT = 1_600_000
const RESUME_AT = RESETS_AT + 60_000

/** A loop whose first iteration fails its check and hits a usage limit. */
function limited(config: Partial<LoopConfig> = {}, duringWait?: (h: Harness) => void) {
  const h = createHarness({
    config: { resumeAtLimitReset: true, ...config },
    checks: [FAIL, PASS]
  })
  h.tools.readUsageLimit.mockReturnValueOnce({ provider: 'claude', resetsAt: RESETS_AT })
  const waiting: { notifications: number; prompts: number }[] = []
  const update = h.store.updateLoop.bind(h.store)
  vi.spyOn(h.store, 'updateLoop').mockImplementation((id, patch) => {
    const row = update(id, patch)
    if (patch.nextIterationAt === RESUME_AT) {
      waiting.push({ notifications: h.notifications.length, prompts: h.prompts.length })
      duringWait?.(h)
    }
    return row
  })
  return { h, waiting }
}

it('waits out a usage limit without telling anyone, then starts the next iteration once', async () => {
  const { h, waiting } = limited()

  await h.run()

  expect(waiting).toEqual([{ notifications: 0, prompts: 1 }])
  expect(h.store.listIterations('loop-1').map((iteration) => iteration.startedAt)).toEqual([
    1_000_000,
    RESUME_AT
  ])
  expect(h.prompts).toHaveLength(2)
  expect(h.notifications.map((n) => n.event)).toEqual(['completed'])
})

it.each([
  {
    hold: 'a pause',
    act: (h: Harness) => h.driver.requestPause(),
    ends: { state: 'paused', pauseReason: 'user' },
    told: []
  },
  {
    hold: 'stop now',
    act: (h: Harness) => h.driver.requestStop('now'),
    ends: { state: 'stopped', pauseReason: null },
    told: []
  }
])('holds through the reset after $hold during the wait', async ({ act, ends, told }) => {
  const { h } = limited({}, act)

  await h.run()

  expect(h.row()).toMatchObject({ ...ends, nextIterationAt: null })
  expect(h.prompts).toHaveLength(1)
  expect(h.notifications.map((n) => n.event)).toEqual(told)
})

it('stops at a time cap reached during the wait', async () => {
  const { h } = limited({ caps: { maxActiveMinutes: 2 } })

  await h.run()

  expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-time' })
  expect(h.state.clock).toBeLessThan(RESUME_AT)
  expect(h.prompts).toHaveLength(1)
  expect(h.notifications.map((n) => n.event)).toEqual(['cap-reached'])
})

it('pauses with one item when it may not resume at the reset', async () => {
  const { h, waiting } = limited({ resumeAtLimitReset: false })

  await h.run()

  expect(waiting).toEqual([])
  expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'usage-limit' })
  expect(h.prompts).toHaveLength(1)
  expect(h.notifications).toEqual([
    { event: 'paused', detail: expect.stringContaining('usage-limit') }
  ])
})
