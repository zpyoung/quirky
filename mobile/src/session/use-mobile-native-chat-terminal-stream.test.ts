import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountHookAsync, type MountedHook } from '../test-support/mounted-react'
import { useMobileNativeChatTerminalStream } from './use-mobile-native-chat-terminal-stream'

describe('useMobileNativeChatTerminalStream', () => {
  const subscriptionsRef = { current: new Map<string, () => void>() }
  const subscribingRef = { current: new Set<string>() }
  const leaseOnlyRef = { current: new Set<string>() }
  const webReadyRef = { current: new Set(['terminal-1']) }
  /** Mirrors the route's subscribe-time coverage guess, which is what decides whether
   *  the host opens a lease-only stream or a streaming one. */
  let subscribeOpensLeaseOnly = false
  const registerSubscription = (handle: string): boolean => {
    subscriptionsRef.current.set(handle, () => {})
    if (subscribeOpensLeaseOnly) {
      leaseOnlyRef.current.add(handle)
    } else {
      leaseOnlyRef.current.delete(handle)
    }
    return true
  }
  const subscribe = vi.fn(registerSubscription)
  const unsubscribe = vi.fn((handle: string) => {
    subscriptionsRef.current.delete(handle)
    leaseOnlyRef.current.delete(handle)
  })
  type Props = {
    showNativeChat: boolean
    activeHandle?: string
    leaseReady?: boolean
    streamRevision?: number
  }
  let hook: MountedHook<Props, ReturnType<typeof useMobileNativeChatTerminalStream>>

  beforeEach(() => {
    subscriptionsRef.current = new Map([['terminal-1', () => {}]])
    subscribingRef.current = new Set()
    leaseOnlyRef.current = new Set()
    subscribeOpensLeaseOnly = false
    webReadyRef.current = new Set(['terminal-1'])
    subscribe.mockReset()
    subscribe.mockImplementation(registerSubscription)
    unsubscribe.mockClear()
  })

  async function mount(props: Props): Promise<void> {
    hook = await mountHookAsync(
      ({
        showNativeChat,
        activeHandle = 'terminal-1',
        leaseReady = true,
        streamRevision = 0
      }: Props) =>
        useMobileNativeChatTerminalStream({
          showNativeChat,
          activeHandle,
          activeTabType: 'terminal',
          leaseReady,
          streamRevision,
          subscriptionsRef,
          subscribingRef,
          leaseOnlyRef,
          webReadyRef,
          subscribe,
          unsubscribe
        }),
      props
    )
  }
  const show = (props: Props) => hook.rerenderAsync(props)
  const notifyWebReady = (handle: string) =>
    act(async () => hook.current.notifyWebReady(handle, false))
  const listHandles = (...lists: string[][]) =>
    act(async () => {
      for (const handles of lists) {
        hook.current.notifyListedHandles(new Set(handles))
      }
    })
  const clearCalls = () => {
    subscribe.mockClear()
    unsubscribe.mockClear()
  }

  /** The stream dies `from`..`to` times over, each seen as a revision with the lease gone. */
  async function tearDown(showNativeChat: boolean, from: number, to: number): Promise<void> {
    for (let revision = from; revision <= to; revision += 1) {
      subscriptionsRef.current.delete('terminal-1')
      await show({ showNativeChat, leaseReady: false, streamRevision: revision })
    }
  }

  /** One dead-PTY round trip: `end` tears the stream down, then the host's `subscribed` answer to
   *  the rearm briefly brings subscription and lease back. */
  async function playDeadPtyRoundTrip(revision: number): Promise<void> {
    await tearDown(true, revision, revision)
    await show({ showNativeChat: true, leaseReady: true, streamRevision: revision })
  }

  it('replaces output with a lease-only stream while covered, then restores output', async () => {
    await mount({ showNativeChat: false })
    await notifyWebReady('terminal-1')
    expect(hook.renders).toHaveLength(1)
    await show({ showNativeChat: true })

    expect(unsubscribe).toHaveBeenNthCalledWith(1, 'terminal-1')
    expect(subscribe).toHaveBeenNthCalledWith(1, 'terminal-1')

    await show({ showNativeChat: false })

    expect(unsubscribe).toHaveBeenNthCalledWith(2, 'terminal-1')
    expect(subscribe).toHaveBeenNthCalledWith(2, 'terminal-1')
  })

  /** switchTab reads coverage that still describes the chat tab being left, so the incoming
   *  terminal gets a lease-only subscribe, which renders nothing. */
  function handOffToTerminalTwo(): void {
    subscribeOpensLeaseOnly = true
    subscribe('terminal-2')
    subscribeOpensLeaseOnly = false
    clearCalls()
  }

  async function handOffFromChatToTerminalTwo(): Promise<void> {
    await mount({ showNativeChat: true })
    handOffToTerminalTwo()
    await show({ showNativeChat: false, activeHandle: 'terminal-2' })
  }

  it('trades a lease-only stream for output when a chat tab hands off to a terminal tab', async () => {
    webReadyRef.current.add('terminal-2')
    await handOffFromChatToTerminalTwo()

    expect(unsubscribe).toHaveBeenCalledWith('terminal-2')
    expect(subscribe).toHaveBeenCalledWith('terminal-2')
    expect(leaseOnlyRef.current.has('terminal-2')).toBe(false)
  })

  it('settles once a lease-only stream has been replaced by a full one', async () => {
    webReadyRef.current.add('terminal-2')
    await handOffFromChatToTerminalTwo()
    clearCalls()

    await show({ showNativeChat: false, activeHandle: 'terminal-2', streamRevision: 1 })

    // A stream that renders is settled — resubscribing it again would be a loop.
    expect(subscribe).not.toHaveBeenCalled()
    expect(unsubscribe).not.toHaveBeenCalled()
  })

  it('repairs a lease-only stream once its WebView reports ready', async () => {
    await handOffFromChatToTerminalTwo()

    // Cold WebView: the resume must wait, and the route's web-ready path sees a live stream.
    expect(subscribe).not.toHaveBeenCalled()

    webReadyRef.current.add('terminal-2')
    await notifyWebReady('terminal-2')

    expect(unsubscribe).toHaveBeenCalledWith('terminal-2')
    expect(subscribe).toHaveBeenCalledWith('terminal-2')
  })

  it('keeps a covered lease-only stream instead of trading it for output (#10681)', async () => {
    subscribeOpensLeaseOnly = true
    await mount({ showNativeChat: true })
    clearCalls()

    await show({ showNativeChat: true, streamRevision: 1 })

    // Swapping it for output would drop the input floor the composer holds.
    expect(subscribe).not.toHaveBeenCalled()
    expect(unsubscribe).not.toHaveBeenCalled()
    expect(leaseOnlyRef.current.has('terminal-1')).toBe(true)
  })

  it('re-subscribes a covered stream torn down under chat (#10681)', async () => {
    await mount({ showNativeChat: true })
    clearCalls()
    // A terminal.list prune or `end` frame drops the subscription and the lease.
    subscriptionsRef.current.delete('terminal-1')
    await show({ showNativeChat: true, leaseReady: false })

    expect(subscribe).toHaveBeenCalledOnce()
    expect(subscribe).toHaveBeenCalledWith('terminal-1')
    // Pins the rearm branch: the resume tail also subscribes, but drops coverage on the way.
    expect(unsubscribe).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'stops rearming a handle whose stream never comes back (covered: %s, #10681)',
    async (showNativeChat) => {
      await mount({ showNativeChat })
      subscribe.mockClear()
      // Dead PTYs answer subscribed/end repeatedly; rearm must stop rather than loop.
      await tearDown(showNativeChat, 1, 6)

      expect(subscribe.mock.calls.length).toBeLessThanOrEqual(3)
    }
  )

  it('does not charge the rearm budget for a subscribe its own gates turned away', async () => {
    await mount({ showNativeChat: true })
    subscribe.mockClear()
    // Locally rejected subscribes never reached the host and must not spend real attempts.
    subscribe.mockImplementation(() => false)
    await tearDown(true, 1, 5)

    expect(subscribe).toHaveBeenCalledTimes(5)
  })

  it('charges the rearm budget for a subscribe the bridge refused before returning', async () => {
    await mount({ showNativeChat: false })
    subscribe.mockClear()
    // A synchronous refusal ends the stream inside subscribe, so no ref ever shows it was sent.
    subscribe.mockImplementation(() => true)
    await tearDown(false, 1, 5)

    expect(subscribe).toHaveBeenCalledTimes(3)
  })

  it.each([true, false])(
    'refills the rearm budget when terminal.list reports the handle again (covered: %s, #10681)',
    async (showNativeChat) => {
      await mount({ showNativeChat })
      await tearDown(showNativeChat, 1, 5)
      subscribe.mockClear()
      await show({ showNativeChat, leaseReady: false, streamRevision: 6 })
      expect(subscribe).not.toHaveBeenCalled()

      // Still-listed dead handles must not refill on every inventory refresh.
      await listHandles(['terminal-1'], ['terminal-1'])
      expect(subscribe).not.toHaveBeenCalled()

      await listHandles([], ['terminal-1'])
      expect(subscribe).toHaveBeenCalledWith('terminal-1')
    }
  )

  it('rearms on a teardown the lease cannot report (#10681)', async () => {
    await mount({ showNativeChat: true })
    subscribe.mockClear()
    // `end` with no preceding `subscribed` leaves the lease, so only the revision re-runs us.
    subscriptionsRef.current.delete('terminal-1')
    await show({ showNativeChat: true, leaseReady: true, streamRevision: 1 })

    expect(subscribe).toHaveBeenCalledWith('terminal-1')
  })

  it('does not let a dead PTY buy a new budget with its own `subscribed` ack', async () => {
    await mount({ showNativeChat: true })
    subscribe.mockClear()
    for (let revision = 1; revision <= 6; revision += 1) {
      await playDeadPtyRoundTrip(revision)
    }

    expect(subscribe.mock.calls.length).toBeLessThanOrEqual(3)
  })

  it('refills the budget for a rearmed stream that outlives the teardown window', async () => {
    vi.useFakeTimers()
    try {
      await mount({ showNativeChat: true })
      subscribe.mockClear()
      for (let revision = 1; revision <= 3; revision += 1) {
        await playDeadPtyRoundTrip(revision)
      }
      expect(subscribe).toHaveBeenCalledTimes(3)

      // This rearm took: the stream is still up well past a dead PTY's teardown window.
      subscribe.mockClear()
      subscriptionsRef.current.set('terminal-1', () => {})
      await show({ showNativeChat: true, leaseReady: true, streamRevision: 4 })
      await act(async () => {
        vi.advanceTimersByTime(5_000)
      })
      await playDeadPtyRoundTrip(5)

      expect(subscribe).toHaveBeenCalledWith('terminal-1')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps an absence marker observed before the budget ran out', async () => {
    await mount({ showNativeChat: true })
    await playDeadPtyRoundTrip(1)
    await playDeadPtyRoundTrip(2)
    // Spending the marker while budget remains would lock a still-listed handle for good.
    await listHandles([], ['terminal-1'])
    await playDeadPtyRoundTrip(3)
    subscribe.mockClear()
    await playDeadPtyRoundTrip(4)
    expect(subscribe).not.toHaveBeenCalled()

    await listHandles(['terminal-1'])
    expect(subscribe).toHaveBeenCalledWith('terminal-1')
  })

  it('keeps asking until a tab snapshot replaces the exhausted handle', async () => {
    await mount({ showNativeChat: true })
    for (let revision = 1; revision <= 3; revision += 1) {
      await playDeadPtyRoundTrip(revision)
    }
    // Exhausted but still listed: the host may yet answer, so nothing to recover from.
    await listHandles(['terminal-1'])
    expect(hook.current.hasTabsRecoveryNeed()).toBe(false)

    // Gone AND out of rearms: only a fresh tab snapshot carries a usable handle.
    await listHandles(['terminal-2'])
    expect(hook.current.hasTabsRecoveryNeed()).toBe(true)
    // An equal cached tab snapshot must leave recovery pending.
    expect(hook.current.hasTabsRecoveryNeed()).toBe(true)

    await show({
      showNativeChat: true,
      activeHandle: 'terminal-2',
      leaseReady: false,
      streamRevision: 4
    })
    expect(hook.current.hasTabsRecoveryNeed()).toBe(false)
  })

  it('resumes a cold-start lease-only stream when WebView readiness arrives late', async () => {
    webReadyRef.current.clear()
    await mount({ showNativeChat: true })
    await show({ showNativeChat: false })

    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(subscribe).toHaveBeenCalledOnce()

    webReadyRef.current.add('terminal-1')
    await notifyWebReady('terminal-1')

    expect(unsubscribe).toHaveBeenNthCalledWith(2, 'terminal-1')
    expect(subscribe).toHaveBeenNthCalledWith(2, 'terminal-1')
  })
})
