// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '../../../../shared/runtime-rpc-envelope'

import { useAskDraftPersistence } from './use-ask-draft-persistence'

function successResponse<T>(result: T): RuntimeRpcResponse<T> {
  return { id: 'req-1', ok: true, result, _meta: { runtimeId: 'rt' } }
}

function stubRuntimeCall(call: ReturnType<typeof vi.fn>) {
  ;(window as unknown as { api: unknown }).api = { runtime: { call } }
}

afterEach(() => {
  delete (window as unknown as { api?: unknown }).api
  vi.useRealTimers()
})

describe('useAskDraftPersistence', () => {
  it('coalesces rapid draft changes into one ask.updatePartial call carrying the latest partial', () => {
    vi.useFakeTimers()
    const call = vi.fn().mockResolvedValue(successResponse({ ok: true }))
    stubRuntimeCall(call)

    const { result } = renderHook(() => useAskDraftPersistence('ask-1', null))
    act(() => {
      result.current({ name: { draft: 'o' } })
      result.current({ name: { draft: 'or' } })
      result.current({ name: { draft: 'quirky' } })
    })
    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(call).toHaveBeenCalledTimes(1)
    expect(call).toHaveBeenCalledWith({
      method: 'ask.updatePartial',
      params: { askId: 'ask-1', partial: { name: { draft: 'quirky' } } }
    })
  })

  it('flushes the pending draft when the card unmounts inside the debounce window', () => {
    vi.useFakeTimers()
    const call = vi.fn().mockResolvedValue(successResponse({ ok: true }))
    stubRuntimeCall(call)

    const { result, unmount } = renderHook(() => useAskDraftPersistence('ask-1', null))
    act(() => result.current({ name: { draft: 'quirky' } }))
    unmount()

    expect(call).toHaveBeenCalledWith({
      method: 'ask.updatePartial',
      params: { askId: 'ask-1', partial: { name: { draft: 'quirky' } } }
    })
  })
})
