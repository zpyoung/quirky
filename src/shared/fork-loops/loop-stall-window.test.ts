import { describe, expect, it } from 'vitest'
import { allocateAttempt, type AllocationAttempt } from './loop-budget-allocation'
import { settledSince, stallWindowStart, type WindowChange } from './loop-stall-window'

const change = (partial: Partial<WindowChange>): WindowChange => ({
  step: 'reset',
  trigger: 'stalled',
  isDone: true,
  afterN: 4,
  ...partial
})

describe('the stall window', () => {
  it('starts again after a step taken because progress stalled', () => {
    expect(stallWindowStart([change({}), change({ afterN: 7, trigger: 'low-value' })], [])).toBe(7)
  })

  it('does not start again for a step that never happened or was only on schedule', () => {
    const changes = [
      change({ isDone: false }),
      change({ step: 'rotate', trigger: 'scheduled' }),
      change({ step: 'rotate', trigger: 'settings' })
    ]
    expect(stallWindowStart(changes, [])).toBeNull()
  })

  it('counts a closed finding as progress', () => {
    expect(stallWindowStart([change({})], [{ n: 6 }])).toBe(6)
  })

  it('counts only the iterations after it, and all of them without one', () => {
    const settled = [1, 2, 3, 4, 5].map((n) => ({ n }))
    expect(settledSince(settled, 3)).toBe(2)
    expect(settledSince(settled, null)).toBe(5)
  })
})

describe('allocateAttempt after a step against a stall', () => {
  const failed: AllocationAttempt = {
    activity: 'work',
    gain: 'none',
    gainValue: 0,
    approach: 'same',
    costMicros: 1
  }
  const isFunded = (attempts: number, attemptsInWindow?: number) =>
    allocateAttempt({
      refusal: null,
      attempts: Array.from({ length: attempts }, () => failed),
      noProgress: true,
      ...(attemptsInWindow === undefined ? {} : { attemptsInWindow })
    }).granted

  it('judges the new session on its own attempts', () => {
    expect(isFunded(5)).toBe(false)
    expect(isFunded(5, 0)).toBe(true)
    expect(isFunded(5, 2)).toBe(true)
    expect(isFunded(5, 3)).toBe(false)
    // the window can reach back past the attempts that are given
    expect(isFunded(5, 9)).toBe(false)
  })
})
