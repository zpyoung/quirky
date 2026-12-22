import type { RefObject } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountHook } from '../test-support/mounted-react'
import type {
  TerminalLiveInputFocusTarget,
  TerminalLiveInputFocusTimerRef
} from './terminal-live-input'
import { useTerminalLiveInputFocus } from './use-terminal-live-input-focus'

type FocusOptions = Parameters<typeof useTerminalLiveInputFocus>[0]

function createFocusTarget(initiallyFocused = false) {
  let focused = initiallyFocused
  return {
    blur: vi.fn(() => {
      focused = false
    }),
    focus: vi.fn(() => {
      focused = true
    }),
    isFocused: () => focused
  }
}

/** The hook over one input, connected to `terminal-a` unless a case says otherwise. */
function mountFocus(input = createFocusTarget(), overrides: Partial<FocusOptions> = {}) {
  const inputRef: RefObject<TerminalLiveInputFocusTarget | null> = { current: input }
  const timerRef: TerminalLiveInputFocusTimerRef = { current: null }
  const activeHandleRef: RefObject<string | null> = { current: 'terminal-a' }
  const props: FocusOptions = {
    activeHandleRef,
    canSend: true,
    inputRef,
    keyboardHeight: 0,
    lifecycleIdentity: null,
    lifecycleKey: 'host-a:worktree-a:connected',
    liveInputEnabled: true,
    reopenFocusedInputWhenKeyboardHidden: true,
    timerRef,
    ...overrides
  }
  const hook = mountHook(useTerminalLiveInputFocus, props)
  return {
    input,
    inputRef,
    timerRef,
    activeHandleRef,
    handlers: () => hook.current,
    tap: (handle = 'terminal-a') => hook.current.handleTerminalTap(handle),
    render: (next: Partial<FocusOptions> = {}) => hook.rerender({ ...props, ...next })
  }
}

describe('terminal live input focus hook', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('defers initial terminal surface focus until the WebView touch has completed', () => {
    vi.useFakeTimers()
    const { input, tap } = mountFocus()

    tap()
    expect(input.focus).not.toHaveBeenCalled()

    vi.runOnlyPendingTimers()
    expect(input.focus).toHaveBeenCalledTimes(1)
  })

  it('reacquires focus for mouse-aware and non-mouse terminal tap notifications', () => {
    vi.useFakeTimers()
    const { input, tap } = mountFocus()

    tap()
    vi.runOnlyPendingTimers()
    tap()
    vi.runAllTimers()

    expect(input.blur).toHaveBeenCalledTimes(1)
    expect(input.focus).toHaveBeenCalledTimes(2)
  })

  it('preserves the focused iPad responder when a hardware keyboard keeps keyboard height at zero', () => {
    vi.useFakeTimers()
    const { input, tap } = mountFocus(createFocusTarget(true), {
      reopenFocusedInputWhenKeyboardHidden: false
    })

    tap()
    vi.runAllTimers()

    expect(input.blur).not.toHaveBeenCalled()
    expect(input.focus).toHaveBeenCalledTimes(1)
  })

  it('cancels focus when navigation reuses the mounted route', () => {
    vi.useFakeTimers()
    const { input: oldInput, inputRef, tap, render } = mountFocus()
    tap()
    const newInput = createFocusTarget()
    inputRef.current = newInput
    render({ lifecycleKey: 'host-a:worktree-b:connected' })
    vi.runOnlyPendingTimers()
    expect(oldInput.focus).not.toHaveBeenCalled()
    expect(newInput.focus).not.toHaveBeenCalled()

    tap()
    vi.runOnlyPendingTimers()
    expect(newInput.focus).toHaveBeenCalledTimes(1)
  })

  it('drops pending focus when reconnect reuses the mounted route', () => {
    vi.useFakeTimers()
    const { input: oldInput, inputRef, tap, render } = mountFocus()
    tap()
    render({
      canSend: false,
      lifecycleIdentity: {},
      lifecycleKey: 'host-a:worktree-a:disconnected'
    })
    vi.runOnlyPendingTimers()
    expect(oldInput.focus).not.toHaveBeenCalled()

    const replacementInput = createFocusTarget()
    inputRef.current = replacementInput
    render({ lifecycleIdentity: {}, lifecycleKey: 'host-a:worktree-a:connected' })
    tap()
    vi.runOnlyPendingTimers()
    expect(replacementInput.focus).toHaveBeenCalledTimes(1)
  })

  it('cancels focus when a retained screen blurs', () => {
    vi.useFakeTimers()
    const { input, timerRef, tap, handlers } = mountFocus()

    tap()
    handlers().resetLiveInputFocus()
    vi.runOnlyPendingTimers()

    expect(timerRef.current).toBeNull()
    expect(input.blur).toHaveBeenCalledTimes(1)
    expect(input.focus).not.toHaveBeenCalled()
  })

  it('does not let stale handle state focus a replacement terminal', () => {
    vi.useFakeTimers()
    const { input: firstInput, inputRef, activeHandleRef, tap, render } = mountFocus()
    tap()

    const replacementInput = createFocusTarget()
    inputRef.current = replacementInput
    activeHandleRef.current = 'terminal-b'
    render()
    vi.runOnlyPendingTimers()

    expect(firstInput.focus).not.toHaveBeenCalled()
    expect(replacementInput.focus).not.toHaveBeenCalled()
    tap('terminal-b')
    vi.runOnlyPendingTimers()
    expect(replacementInput.focus).toHaveBeenCalledTimes(1)
  })

  it('keeps the native focus target immediate outside the WebView tap path', () => {
    const { input, handlers } = mountFocus()

    handlers().focusLiveInput()

    expect(input.focus).toHaveBeenCalledTimes(1)
  })
})
