import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountHookAsync } from '../test-support/mounted-react'
import type { RpcClient } from '../transport/rpc-client'
import type { MobileNativeChatVisualRead } from './mobile-native-chat-visual-read'

const reads = vi.hoisted(() => {
  const next: MobileNativeChatVisualRead[] = []
  return { next, calls: 0 }
})

vi.mock('./mobile-native-chat-visual-read', () => ({
  cachedMobileNativeChatVisual: () => null,
  readMobileNativeChatVisual: () => {
    reads.calls += 1
    return Promise.resolve(reads.next.shift() ?? { kind: 'unreachable' })
  }
}))

import { useMobileNativeChatVisual } from './use-mobile-native-chat-visual'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read module is mocked; the client is only an identity here.
const source = { client: {} as RpcClient, sessionId: 'session-1' }

const mount = () =>
  mountHookAsync((path: string) => useMobileNativeChatVisual(source, path), 'chart.html')
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

describe('useMobileNativeChatVisual', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    reads.next = []
    reads.calls = 0
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('re-asks a bounded number of times when the host does not answer, then shows unavailable', async () => {
    const hook = await mount()
    expect(reads.calls).toBe(1)
    await advance(1_500)
    await advance(5_000)
    expect(reads.calls).toBe(3)
    expect(hook.current.state).toEqual({ kind: 'unavailable' })
    await advance(60_000)
    expect(reads.calls).toBe(3)
  })

  it('does not latch a failure: a retry asks again and can succeed', async () => {
    const ready = { kind: 'ready' as const, html: '<p>', revision: 'a'.repeat(32) }
    reads.next = [{ kind: 'refused' }, ready]
    const hook = await mount()
    expect(hook.current.state).toEqual({ kind: 'unavailable' })
    await act(async () => {
      hook.current.retry()
    })
    expect(reads.calls).toBe(2)
    expect(hook.current.state).toEqual(ready)
  })

  it('stops re-asking after unmount', async () => {
    const hook = await mount()
    hook.unmount()
    await advance(60_000)
    expect(reads.calls).toBe(1)
  })
})
