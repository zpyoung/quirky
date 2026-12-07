// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_FOCUS_TTL_MS } from '../../../../shared/avatar/avatar-agent-contract'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

const mocks = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({})),
  foreground: true
}))

vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.callRuntimeRpc }))
vi.mock('@/components/terminal-pane/terminal-notification-pane-visibility', () => ({
  isQuirkyWindowForegroundFocused: () => mocks.foreground
}))

import { useReportAgentFocus } from './use-report-agent-focus'

const local: RuntimeClientTarget = { kind: 'local' }

function reports(): unknown[] {
  return mocks.callRuntimeRpc.mock.calls.map(([, method, params]) => [method, params])
}

const chat = (sessionId: string): unknown[] => [
  'client.reportFocus',
  { target: { kind: 'chat', sessionId } }
]
const cleared: unknown[] = ['client.reportFocus', { target: null }]

beforeEach(() => {
  vi.useFakeTimers()
  mocks.foreground = true
  mocks.callRuntimeRpc.mockClear()
  mocks.callRuntimeRpc.mockImplementation(async () => ({}))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useReportAgentFocus', () => {
  it('reports the chat when viewed, again before the host forgets it, and clears on unmount', () => {
    const { unmount } = renderHook(() =>
      useReportAgentFocus({ target: local, sessionId: 's1', viewed: true })
    )
    expect(reports()).toEqual([chat('s1')])

    act(() => {
      vi.advanceTimersByTime(AVATAR_FOCUS_TTL_MS / 2)
    })
    expect(reports()).toEqual([chat('s1'), chat('s1')])

    unmount()
    expect(reports()).toEqual([chat('s1'), chat('s1'), cleared])

    act(() => {
      vi.advanceTimersByTime(AVATAR_FOCUS_TTL_MS)
    })
    expect(reports()).toHaveLength(3)
  })

  it('reports nothing while the chat is not viewed, and clears when it stops being viewed', () => {
    const { rerender } = renderHook(
      ({ viewed }) => useReportAgentFocus({ target: local, sessionId: 's1', viewed }),
      { initialProps: { viewed: false } }
    )
    expect(reports()).toEqual([])

    rerender({ viewed: true })
    expect(reports()).toEqual([chat('s1')])

    rerender({ viewed: false })
    expect(reports()).toEqual([chat('s1'), cleared])
  })

  it('treats a window that lost focus as not viewing', () => {
    renderHook(() => useReportAgentFocus({ target: local, sessionId: 's1', viewed: true }))
    expect(reports()).toEqual([chat('s1')])

    act(() => {
      mocks.foreground = false
      window.dispatchEvent(new Event('blur'))
    })
    expect(reports()).toEqual([chat('s1'), cleared])

    act(() => {
      mocks.foreground = true
      window.dispatchEvent(new Event('focus'))
    })
    expect(reports()).toEqual([chat('s1'), cleared, chat('s1')])
  })

  it('does not clear a host that already moved on to another chat', () => {
    const first = renderHook(() =>
      useReportAgentFocus({ target: local, sessionId: 's1', viewed: true })
    )
    renderHook(() => useReportAgentFocus({ target: local, sessionId: 's2', viewed: true }))
    first.unmount()

    expect(reports()).toEqual([chat('s1'), chat('s2')])
  })

  it('ignores a host that rejects the method', async () => {
    mocks.callRuntimeRpc.mockRejectedValue(new Error('method_not_found'))

    const { unmount } = renderHook(() =>
      useReportAgentFocus({ target: local, sessionId: 's1', viewed: true })
    )
    unmount()
    await vi.advanceTimersByTimeAsync(0)

    expect(reports()).toEqual([chat('s1'), cleared])
  })
})
