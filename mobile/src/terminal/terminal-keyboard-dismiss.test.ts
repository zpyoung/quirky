import { describe, expect, it, vi } from 'vitest'

import { dismissTerminalKeyboard } from './terminal-keyboard-dismiss'

describe('dismissTerminalKeyboard', () => {
  it('clears pending live input focus before blur and dismiss', () => {
    const calls: string[] = []
    const clearPendingLiveInputFocus = vi.fn(() => calls.push('clear'))
    const liveInput = { blur: vi.fn(() => calls.push('live-blur')) }
    const commandInput = { blur: vi.fn(() => calls.push('command-blur')) }
    const dismissKeyboard = vi.fn(() => calls.push('dismiss'))

    dismissTerminalKeyboard({
      clearPendingLiveInputFocus,
      commandInput,
      dismissKeyboard,
      liveInput
    })

    expect(calls).toEqual(['clear', 'live-blur', 'command-blur', 'dismiss'])
  })

  it.each([
    { name: 'blurs both live and buffered command inputs', live: true, command: true },
    { name: 'dismisses the keyboard without a live input handle', live: false, command: true },
    {
      name: 'dismisses the keyboard without a buffered command input handle',
      live: true,
      command: false
    }
  ])('$name', ({ live, command }) => {
    const liveInput = live ? { blur: vi.fn() } : null
    const commandInput = command ? { blur: vi.fn() } : undefined
    const dismissKeyboard = vi.fn()

    dismissTerminalKeyboard({
      clearPendingLiveInputFocus: vi.fn(),
      commandInput,
      dismissKeyboard,
      liveInput
    })

    for (const input of [liveInput, commandInput]) {
      if (input) {
        expect(input.blur).toHaveBeenCalledTimes(1)
      }
    }
    expect(dismissKeyboard).toHaveBeenCalledTimes(1)
  })

  it('still clears focus and dismisses when both input handles are missing', () => {
    const calls: string[] = []
    const clearPendingLiveInputFocus = vi.fn(() => calls.push('clear'))
    const dismissKeyboard = vi.fn(() => calls.push('dismiss'))

    dismissTerminalKeyboard({
      clearPendingLiveInputFocus,
      commandInput: undefined,
      dismissKeyboard,
      liveInput: null
    })

    expect(calls).toEqual(['clear', 'dismiss'])
  })
})
