// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startPluginChatViewWaitLimit } from './plugin-chat-view-wait-limit'

let visibility: DocumentVisibilityState

beforeEach(() => {
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the wait limit of a plugin view', () => {
  it('does not count the time the window is hidden', () => {
    const over = vi.fn()
    startPluginChatViewWaitLimit(over)

    vi.advanceTimersByTime(4_000)
    visibility = 'hidden'
    vi.advanceTimersByTime(60_000)
    visibility = 'visible'
    vi.advanceTimersByTime(5_000)
    expect(over).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1_000)
    expect(over).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('counts a sleep as one second at most', () => {
    const over = vi.fn()
    startPluginChatViewWaitLimit(over)

    // a waking machine fires the overdue timer once, with the clock far ahead
    vi.setSystemTime(Date.now() + 3_600_000)
    vi.advanceTimersByTime(1_000)

    expect(over).not.toHaveBeenCalled()
  })
})
