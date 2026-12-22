import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountHook } from '../test-support/mounted-react'

const native = vi.hoisted(() => {
  // Annotated rather than asserted: the literal alone narrows to 'ios' and the tests reassign it.
  const platform: { os: 'ios' | 'android' | 'web' } = { os: 'ios' }
  return {
    platform,
    addEventListener: vi.fn((_event: string, _handler: () => boolean) => ({ remove: vi.fn() }))
  }
})

vi.mock('react-native', () => ({
  BackHandler: {
    addEventListener: (event: string, handler: () => boolean) =>
      native.addEventListener(event, handler)
  },
  get Platform() {
    return { OS: native.platform.os }
  }
}))

import { useMobileFilePreviewBack } from './use-mobile-file-preview-back'

type Props = { hasUnsavedDraft: boolean; leave: () => void }

const render = (hasUnsavedDraft: boolean, leave: () => void) =>
  mountHook((props: Props) => useMobileFilePreviewBack(props), { hasUnsavedDraft, leave })

beforeEach(() => {
  native.platform.os = 'ios'
  native.addEventListener.mockClear()
})

describe('leaving the file preview', () => {
  function asked() {
    const leave = vi.fn()
    const hook = render(true, leave)
    act(() => {
      hook.current.requestBack()
    })
    return { hook, leave }
  }

  it('leaves straight away when there is nothing to lose', () => {
    const leave = vi.fn()
    const hook = render(false, leave)
    act(() => {
      expect(hook.current.requestBack()).toBe(true)
    })
    expect(leave).toHaveBeenCalledTimes(1)
    expect(hook.current.confirmingDiscard).toBe(false)
  })

  it('asks before dropping an unsaved draft, and does not leave while it is asking', () => {
    const leave = vi.fn()
    const hook = render(true, leave)
    act(() => {
      expect(hook.current.requestBack()).toBe(true)
    })
    expect(leave).not.toHaveBeenCalled()
    expect(hook.current.confirmingDiscard).toBe(true)
  })

  it('stays on the answer to stay', () => {
    const { hook, leave } = asked()
    act(() => hook.current.stay())
    expect(hook.current.confirmingDiscard).toBe(false)
    expect(leave).not.toHaveBeenCalled()
  })

  it('leaves once, on the answer to discard', () => {
    const { hook, leave } = asked()
    act(() => hook.current.discard())
    expect(hook.current.confirmingDiscard).toBe(false)
    expect(leave).toHaveBeenCalledTimes(1)
  })

  it('drops the question when the draft it was about is gone, and does not re-show it on the next edit', () => {
    const { hook, leave } = asked()
    expect(hook.current.confirmingDiscard).toBe(true)
    hook.rerender({ hasUnsavedDraft: false, leave })
    expect(hook.current.confirmingDiscard).toBe(false)
    expect(leave).not.toHaveBeenCalled()
    // Nobody asked to leave again, so the next edit must not bring the prompt back.
    hook.rerender({ hasUnsavedDraft: true, leave })
    expect(hook.current.confirmingDiscard).toBe(false)
    expect(leave).not.toHaveBeenCalled()
  })

  it('arms the hardware back press natively', () => {
    render(false, vi.fn())
    expect(native.addEventListener).toHaveBeenCalledTimes(1)
    expect(native.addEventListener.mock.calls[0]?.[0]).toBe('hardwareBackPress')
  })

  it('registers once across a rebuilt handler, rather than per dependency change', () => {
    const leave = vi.fn()
    const hook = render(false, leave)
    expect(native.addEventListener).toHaveBeenCalledTimes(1)
    hook.rerender({ hasUnsavedDraft: true, leave })
    expect(native.addEventListener).toHaveBeenCalledTimes(1)
    // The newest handler answers: the prompt, not the leave it replaced.
    let handled = false
    act(() => {
      handled = native.addEventListener.mock.calls[0]?.[1]?.() ?? false
    })
    expect(handled).toBe(true)
    expect(leave).not.toHaveBeenCalled()
    expect(hook.current.confirmingDiscard).toBe(true)
  })
})
