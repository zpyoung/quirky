import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HarnessToolStarts } from './harness-tool-starts'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it.each([
  ['before', true],
  ['after', false]
])('lets a report through when Pi names its call %s it was asked for', async (_when, first) => {
  const tools = new HarnessToolStarts()
  if (first) {
    tools.start('call-1')
  }
  const started = vi.fn()
  const waiting = tools.whenStarted('call-1').then(started)
  if (!first) {
    tools.start('call-2')
    await vi.advanceTimersByTimeAsync(0)
    expect(started).not.toHaveBeenCalled()
    tools.start('call-1')
  }
  await waiting
  expect(started).toHaveBeenCalledOnce()
})

it('does not hold a report back for a call Pi never names', async () => {
  const waiting = new HarnessToolStarts().whenStarted('call-1')
  await vi.runAllTimersAsync()
  await expect(waiting).resolves.toBeUndefined()
})
