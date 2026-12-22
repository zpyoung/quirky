import { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountHookAsync } from '../test-support/mounted-react'
import {
  mobileNativeChatComposerPlaceholder,
  useMobileNativeChatInputLease,
  useSettledMobileNativeChatInputLock
} from './use-mobile-native-chat-input-lease'

const useTerminalLease = (connected: boolean) =>
  useMobileNativeChatInputLease({ activeHandle: 'terminal', connected })

describe('useMobileNativeChatInputLease', () => {
  it('unlocks only after acknowledgement and clears on disconnect', async () => {
    const hook = await mountHookAsync<boolean, ReturnType<typeof useTerminalLease>>(
      useTerminalLease,
      true
    )
    const lease = () => hook.current
    expect(lease().ready).toBe(false)
    expect(lease().lockReason).toBe('waiting')
    act(() => lease().markReady('terminal'))
    expect(lease().ready).toBe(true)
    expect(lease().lockReason).toBeNull()

    act(() => {
      lease().clear()
    })
    expect(lease().ready).toBe(false)
    act(() => lease().markReady('terminal'))
    expect(lease().ready).toBe(true)

    await hook.rerenderAsync(false)
    expect(lease().ready).toBe(false)
    expect(lease().lockReason).toBe('disconnected')
  })

  it('reports whether a clear actually dropped a lease', async () => {
    const hook = await mountHookAsync<boolean, ReturnType<typeof useTerminalLease>>(
      useTerminalLease,
      true
    )
    const lease = () => hook.current
    // The route reads this to tell a real teardown from one React never sees.
    expect(lease().clear('terminal')).toBe(false)
    expect(lease().clear()).toBe(false)

    act(() => lease().markReady('terminal'))
    let dropped: boolean | undefined
    act(() => {
      dropped = lease().clear('terminal')
    })
    expect(dropped).toBe(true)
    expect(lease().ready).toBe(false)
    expect(lease().clear('terminal')).toBe(false)

    act(() => lease().markReady('other'))
    expect(lease().clear()).toBe(true)
  })
})

describe('useSettledMobileNativeChatInputLock', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds each edge until the lease has stopped flapping', async () => {
    vi.useFakeTimers()
    const hook = await mountHookAsync<'waiting' | 'disconnected' | null, string | null>(
      useSettledMobileNativeChatInputLock,
      'waiting'
    )
    const advance = (ms: number) =>
      act(() => {
        vi.advanceTimersByTime(ms)
      })
    expect(hook.current).toBeNull()
    advance(600)
    expect(hook.current).toBe('waiting')

    // A brief unlock that reverts inside the settle window never reaches the composer.
    hook.rerender(null)
    advance(300)
    hook.rerender('disconnected')
    advance(600)
    expect(hook.current).toBe('disconnected')

    hook.rerender(null)
    advance(600)
    expect(hook.current).toBeNull()
  })
})

describe("the phone chat composer's placeholder", () => {
  it('says a message runs after the stop while the chat reads Stopping', () => {
    expect(mobileNativeChatComposerPlaceholder(null, 'queue')).toBe(
      'Queue a message to run after the stop'
    )
    // Where the host does not queue sends, it holds the message until the stop lands.
    expect(mobileNativeChatComposerPlaceholder(null, 'send')).toBe(
      'Send a message to run after the stop'
    )
  })

  it('reads as usual otherwise', () => {
    expect(mobileNativeChatComposerPlaceholder(null, undefined)).toBe('Message, @files, /commands')
  })

  it('says why the composer is locked first', () => {
    expect(mobileNativeChatComposerPlaceholder('disconnected', 'queue')).toBe('Reconnecting…')
    expect(mobileNativeChatComposerPlaceholder('waiting', 'queue')).toBe('Waiting for terminal…')
  })
})
