// @vitest-environment happy-dom

import { cleanup, renderHook } from '@testing-library/react'
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePluginChatViews } from './plugin-chat-view-directory'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'api')
})

describe('reading the list of chat views', () => {
  it('tries a failed read again, waiting longer each time', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const chatViews = vi.fn(async () => {
      throw new Error('the list broke')
    })
    Reflect.set(window, 'api', { plugins: { chatViews, onChatViewsChanged: () => () => {} } })

    renderHook(() => usePluginChatViews())
    await act(() => vi.advanceTimersByTimeAsync(999))
    expect(chatViews).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(chatViews).toHaveBeenCalledTimes(2)
    await act(() => vi.advanceTimersByTimeAsync(1999))
    expect(chatViews).toHaveBeenCalledTimes(2)
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(chatViews).toHaveBeenCalledTimes(3)
  })
})
