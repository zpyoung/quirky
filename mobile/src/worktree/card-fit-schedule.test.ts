import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCardFitSchedule } from './card-fit-schedule'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

function scheduled(changes: boolean[] = []) {
  const fit = vi.fn(() => changes.shift() ?? false)
  return { fit, schedule: createCardFitSchedule(fit) }
}

describe('when the phone fits its cards', () => {
  it('fits at once, then until the measured heights agree', () => {
    const { fit, schedule } = scheduled([true, true, false])
    schedule.begin()
    expect(fit).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(150)
    expect(fit).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1000)
    expect(fit).toHaveBeenCalledTimes(3)
  })

  it('gives up on heights that never agree', () => {
    const fit = vi.fn(() => true)
    createCardFitSchedule(fit).begin()
    vi.advanceTimersByTime(5000)
    expect(fit).toHaveBeenCalledTimes(4)
  })

  it('never fits under a finger, and fits once it lifts and the list stops', () => {
    const { fit, schedule } = scheduled()
    schedule.setTouching(true)
    schedule.begin()
    vi.advanceTimersByTime(1000)
    expect(fit).not.toHaveBeenCalled()
    // A scroll takes the touch over from the row, then coasts.
    schedule.setDragging(true)
    schedule.setTouching(false)
    vi.advanceTimersByTime(1000)
    expect(fit).not.toHaveBeenCalled()
    schedule.setDragging(false)
    for (let frame = 0; frame < 20; frame++) {
      schedule.scrolled()
      vi.advanceTimersByTime(16)
    }
    expect(fit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(150)
    expect(fit).toHaveBeenCalledTimes(1)
  })

  it('leaves the cards alone when only a height changes', () => {
    const { fit, schedule } = scheduled()
    schedule.begin()
    vi.advanceTimersByTime(150)
    fit.mockClear()
    schedule.heightChanged()
    vi.advanceTimersByTime(1000)
    expect(fit).not.toHaveBeenCalled()
  })
})
