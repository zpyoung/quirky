import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BehaviorReviewState, RequirementResults } from './behavior-review'
import { followBehaviorReview, type BehaviorReviewAsk } from './follow-behavior-review'

const building: BehaviorReviewState = { state: 'building', phase: 'before', done: 0, total: 0 }
const ready = (summary: string, requirements?: RequirementResults): BehaviorReviewState => {
  const version = { generation: 'g', complete: true, capturedAt: 0 }
  return {
    state: 'ready',
    summary,
    ...(requirements ? { requirements } : {}),
    review: {
      basis: 'pinned-trees',
      before: version,
      after: version,
      partial: false,
      changes: [],
      omitted: 0,
      notCompared: 0
    }
  }
}
const revoked: BehaviorReviewState = { state: 'unavailable', reason: 'not-enabled' }

function follow() {
  const host = { state: building as BehaviorReviewState | null, online: true }
  const read = vi.fn(async (_ask: BehaviorReviewAsk) => {
    const { state, online } = host
    if (!online) {
      throw new Error('disconnected')
    }
    return state
  })
  const told: string[] = []
  const stop = followBehaviorReview(
    read,
    { start: true, retry: true },
    (state) => told.push(state.state === 'ready' ? state.summary : state.state),
    () => told.push('lost')
  )
  return { host, read, told, stop }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('reads a settled comparison again, and replaces it once the grant is gone', async () => {
  const { host, read, told } = follow()
  await vi.advanceTimersByTimeAsync(0)
  host.state = ready('one')
  await vi.advanceTimersByTimeAsync(1_500)
  expect(told).toEqual(['building', 'one'])
  // Asking for another try again would have the host start over each time.
  expect(read.mock.calls.map(([{ retry }]) => retry)).toEqual([true, false])

  await vi.advanceTimersByTimeAsync(30_000)
  expect(read).toHaveBeenCalledTimes(3)
  expect(told).toEqual(['building', 'one'])

  host.state = ready('two')
  await vi.advanceTimersByTimeAsync(30_000)
  host.state = revoked
  await vi.advanceTimersByTimeAsync(30_000)
  expect(told).toEqual(['building', 'one', 'two', 'unavailable'])
  await vi.advanceTimersByTimeAsync(300_000)
  expect(read).toHaveBeenCalledTimes(5)
})

it('goes on after a lost connection until it is told to stop', async () => {
  const { host, read, told, stop } = follow()
  host.state = ready('one')
  await vi.advanceTimersByTimeAsync(1_500)
  expect(told).toEqual(['building', 'one'])
  host.online = false
  await vi.advanceTimersByTimeAsync(30_000 + 2_000)
  expect(read).toHaveBeenCalledTimes(4)
  Object.assign(host, { online: true, state: revoked })
  await vi.advanceTimersByTimeAsync(4_000)
  expect(told).toEqual(['building', 'one', 'lost', 'lost', 'unavailable'])
  stop()

  const other = follow()
  other.host.state = ready('one')
  await vi.advanceTimersByTimeAsync(1_500)
  other.stop()
  await vi.advanceTimersByTimeAsync(300_000)
  expect(other.read).toHaveBeenCalledTimes(2)
})

it('asks soon again while the requirements are read, and not once they are there', async () => {
  const { host, read, told } = follow()
  host.state = ready('one', { state: 'reading', text: 'Being read.' })
  await vi.advanceTimersByTimeAsync(3_000)
  expect(read).toHaveBeenCalledTimes(3)
  host.state = ready('two', { state: 'failed', text: 'Not read.' })
  await vi.advanceTimersByTimeAsync(1_500 + 29_000)
  expect(read).toHaveBeenCalledTimes(4)
  expect(told).toEqual(['building', 'one', 'two'])
})

it('tells what it already told once more after a read failed, because that took some of it away', async () => {
  const { host, told } = follow()
  host.state = ready('one')
  await vi.advanceTimersByTimeAsync(1_500)
  host.online = false
  await vi.advanceTimersByTimeAsync(30_000)
  host.online = true
  await vi.advanceTimersByTimeAsync(2_000)
  expect(told).toEqual(['building', 'one', 'lost', 'one'])
  host.state = null
  await vi.advanceTimersByTimeAsync(30_000)
  expect(told.at(-1)).toBe('lost')
})
