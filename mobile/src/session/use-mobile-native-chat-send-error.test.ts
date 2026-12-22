import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountHookAsync, type MountedHook } from '../test-support/mounted-react'
import {
  useMobileNativeChatSendError,
  type MobileNativeChatCommandRefusalCauses
} from './use-mobile-native-chat-send-error'

type HookApi = ReturnType<typeof useMobileNativeChatSendError>
type Props = {
  scopeKey: string | null
  bannerMounted?: boolean
  causes?: MobileNativeChatCommandRefusalCauses | null
}

describe('useMobileNativeChatSendError', () => {
  let hook: MountedHook<Props, HookApi>
  const showToast = vi.fn()
  const api = () => hook.current

  function useRouteSendError({ scopeKey, bannerMounted = true, causes = null }: Props): HookApi {
    const sendError = useMobileNativeChatSendError({ scopeKey, showToast })
    sendError.bannerMountedRef.current = bannerMounted
    // As the route does each render, with what the chat shows.
    sendError.keepWhile(causes)
    return sendError
  }
  async function render(props: Props = { scopeKey: 'terminal-1' }): Promise<void> {
    hook = await mountHookAsync<Props, HookApi>(useRouteSendError, props)
  }
  const switchTo = (scopeKey: string) => hook.rerenderAsync({ scopeKey })
  const showing = (causes: MobileNativeChatCommandRefusalCauses) =>
    hook.rerenderAsync({ scopeKey: 'terminal-1', causes })
  const show = (...args: Parameters<HookApi['show']>) => act(async () => api().show(...args))
  const clear = () => act(async () => api().clear())
  const advance = (ms: number) =>
    act(async () => {
      vi.advanceTimersByTime(ms)
    })

  beforeEach(() => {
    showToast.mockClear()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('a /clear refused while the agent works goes when the agent stops, and stays gone', async () => {
    const line = "The agent is still working. Run /clear when it's done."
    await render()
    await showing({ working: true, prompt: false })
    await show(line, { refusedWhile: 'working' })
    expect(api().message).toBe(line)
    await showing({ working: true, prompt: false })
    expect(api().message).toBe(line)

    await showing({ working: false, prompt: false })
    expect(api().message).toBeNull()
    // Dropped, not hidden: the agent working again is not what that press was refused for.
    await showing({ working: true, prompt: false })
    expect(api().message).toBeNull()
  })

  it('a refusal behind a question goes once it is answered', async () => {
    await render()
    await showing({ working: false, prompt: true })
    await show("Answer the agent's question or approval, then run /clear.", {
      refusedWhile: 'prompt'
    })
    await showing({ working: false, prompt: false })
    expect(api().message).toBeNull()
  })

  it('a failure naming nothing the phone shows, or background tasks it cannot see, stays', async () => {
    await render()
    await show('Message not sent')
    await showing({ working: false, prompt: false })
    expect(api().message).toBe('Message not sent')
    await show('Background tasks are still running.', { refusedWhile: 'background' })
    await showing({ working: false, prompt: false })
    expect(api().message).toBe('Background tasks are still running.')
  })

  it('holds a failure for four seconds, then drops it', async () => {
    await render()
    await show('a')
    expect(api().message).toBe('a')

    await advance(4000)
    expect(api().message).toBeNull()
  })

  it('restarts the hold when a second failure lands mid-hold', async () => {
    await render()
    await show('a')
    await advance(3000)
    await show('b')

    // The first failure's timer must not survive to clear the second message.
    await advance(3000)
    expect(api().message).toBe('b')

    await advance(1000)
    expect(api().message).toBeNull()
  })

  it('clears immediately and cancels the pending hold', async () => {
    await render()
    await show('a')
    await clear()
    expect(api().message).toBeNull()

    await show('b')
    await clear()
    await advance(10_000)
    expect(api().message).toBeNull()
  })

  it('drops a held failure when the scope changes', async () => {
    await render()
    await show('a')
    expect(api().message).toBe('a')

    await switchTo('terminal-2')
    expect(api().message).toBeNull()
    await switchTo('terminal-1')
    expect(api().message).toBeNull()
  })

  it('falls back to the toast when the banner is not mounted', async () => {
    await render({ scopeKey: 'terminal-1', bannerMounted: false })
    // A deferred failure landing after the user left chat must still be seen.
    await show('Delivery unconfirmed')

    expect(showToast).toHaveBeenCalledWith('Delivery unconfirmed', 1600)
    expect(api().message).toBeNull()
  })

  it('toasts a deferred failure that resolves after the user switched tabs', async () => {
    await render()
    const showFromTabA = api().show

    await switchTo('terminal-2')
    await act(async () => showFromTabA('Message not sent'))

    // The banner belongs to terminal-2 now, so A's failure must not paint there.
    expect(api().message).toBeNull()
    expect(showToast).toHaveBeenCalledWith('Message not sent', 1600)
  })

  it('does not let a stale scope clear the banner the live scope is showing', async () => {
    await render()
    const clearFromTabA = api().clear

    await switchTo('terminal-2')
    await show('b')
    // An accepted card action from tab A resolving late must not retire B's warning.
    await act(async () => clearFromTabA())

    expect(api().message).toBe('b')
  })

  it('toasts a failure that resolves after the route unmounted', async () => {
    await render()
    const showWhileMounted = api().show

    hook.unmount()
    // An unmount leaves bannerMountedRef stuck true, aimed at a banner that is gone.
    await act(async () => showWhileMounted('Delivery unconfirmed'))

    expect(showToast).toHaveBeenCalledWith('Delivery unconfirmed', 1600)
  })

  it('does not fire the hold timer after unmount', async () => {
    await render()
    await show('a')

    const errors: unknown[] = []
    const original = console.error
    const spy = vi.spyOn(console, 'error').mockImplementation((...args) => {
      if (typeof args[0] === 'string' && args[0].includes('react-test-renderer is deprecated')) {
        return
      }
      errors.push(args[0])
      original(...args)
    })
    try {
      hook.unmount()
      act(() => {
        vi.advanceTimersByTime(4000)
      })
    } finally {
      spy.mockRestore()
    }
    expect(errors).toEqual([])
  })
})
