// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { subscribeRuntimeEnvironment } from '@/runtime/runtime-environment-pairing-refresh'
import type { RuntimeEnvironmentSubscriptionHandle } from '../../../../../preload/runtime-environment-subscriptions'
import type { BrowserGuestDocumentEvent } from '../../../../../shared/browser-guest-document-event'
import { useRemoteBrowserGuestDocumentWatch } from './use-remote-browser-guest-document-watch'

vi.mock('@/runtime/runtime-environment-pairing-refresh', () => ({
  subscribeRuntimeEnvironment: vi.fn()
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.resetAllMocks()
})

it('reopens a watch that ends before its subscription handle arrives', async () => {
  vi.useFakeTimers()
  const subscribe = vi.mocked(subscribeRuntimeEnvironment)
  const firstHandle = Promise.withResolvers<RuntimeEnvironmentSubscriptionHandle>()
  const firstUnsubscribe = vi.fn()
  const secondUnsubscribe = vi.fn()
  subscribe.mockReturnValueOnce(firstHandle.promise).mockResolvedValueOnce({
    unsubscribe: secondUnsubscribe,
    sendBinary: vi.fn()
  })
  const events: BrowserGuestDocumentEvent[] = []
  const { unmount } = renderHook(() =>
    useRemoteBrowserGuestDocumentWatch({
      enabled: true,
      environmentId: 'host',
      worktree: 'worktree:workspace',
      remotePageId: 'page',
      onEvent: (event) => events.push(event)
    })
  )
  const first = subscribe.mock.calls[0][1]
  await act(async () => {
    first.onResponse({
      id: 'first',
      ok: true,
      result: { type: 'end' },
      _meta: { runtimeId: 'host' }
    })
    await vi.advanceTimersToNextTimerAsync()
    firstHandle.resolve({ unsubscribe: firstUnsubscribe, sendBinary: vi.fn() })
  })
  first.onResponse({
    id: 'first',
    ok: true,
    result: { type: 'domReady' },
    _meta: { runtimeId: 'host' }
  })
  subscribe.mock.calls[1][1].onResponse({
    id: 'second',
    ok: true,
    result: { type: 'domReady' },
    _meta: { runtimeId: 'host' }
  })
  expect(events).toEqual([{ type: 'documentStart' }, { type: 'domReady' }])
  expect(firstUnsubscribe).toHaveBeenCalledOnce()
  unmount()
  expect(secondUnsubscribe).toHaveBeenCalledOnce()
})
