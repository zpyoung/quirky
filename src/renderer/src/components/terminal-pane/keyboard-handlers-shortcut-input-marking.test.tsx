// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PtyTransport } from './pty-transport-types'
import { useTerminalKeyboardShortcuts } from './terminal-keyboard-hook'

type KeyboardHandlersDeps = Parameters<typeof useTerminalKeyboardShortcuts>[0]

function keyboardEvent(
  type: 'keydown' | 'keyup',
  overrides: KeyboardEventInit & { keyCode: number; timeStamp: number; isComposing?: boolean }
): KeyboardEvent {
  const event = new KeyboardEvent(type, {
    bubbles: true,
    cancelable: true,
    ...overrides
  })
  Object.defineProperties(event, {
    isComposing: { value: overrides.isComposing ?? false },
    keyCode: { value: overrides.keyCode },
    timeStamp: { value: overrides.timeStamp }
  })
  return event
}

type ShortcutBinding = { markShortcutTerminalInputSent: ReturnType<typeof vi.fn> }

function createHarness(bindings?: Map<number, ShortcutBinding>): {
  deps: KeyboardHandlersDeps
  sendInput: ReturnType<typeof vi.fn>
  terminalInput: HTMLTextAreaElement
  dispose: () => void
} {
  const scope = document.createElement('div')
  const terminalElement = document.createElement('div')
  const terminalInput = document.createElement('textarea')
  terminalInput.className = 'xterm-helper-textarea'
  terminalElement.append(terminalInput)
  scope.append(terminalElement)
  document.body.append(scope)

  const sendInput = vi.fn(() => true)
  const transport = {
    getPtyId: () => 'pty-1',
    sendInput
  } as unknown as PtyTransport
  const pane = {
    id: 1,
    leafId: '00000000-0000-4000-8000-000000000001',
    terminal: {
      element: terminalElement,
      focus: vi.fn(),
      getSelection: vi.fn(() => '')
    }
  }
  const manager = {
    getActivePane: () => pane,
    getPanes: () => [pane]
  } as unknown as PaneManager
  const deps: KeyboardHandlersDeps = {
    tabId: 'tab-1',
    worktreeId: 'worktree-1',
    isActive: true,
    keyboardScopeRef: { current: scope },
    managerRef: { current: manager },
    paneTransportsRef: { current: new Map([[pane.id, transport]]) },
    panePtyBindingsRef: { current: (bindings ?? new Map()) as never },
    paneCwdRef: { current: new Map() },
    fallbackCwd: '',
    expandedPaneIdRef: { current: null },
    setExpandedPane: vi.fn(),
    restoreExpandedLayout: vi.fn(),
    refreshPaneSizes: vi.fn(),
    persistLayoutSnapshot: vi.fn(),
    toggleExpandPane: vi.fn(),
    setSearchOpen: vi.fn(),
    focusSearchInput: vi.fn(),
    onSearchSelectedText: vi.fn(),
    onRequestClosePane: vi.fn(),
    onClearPaneScrollback: vi.fn(),
    onSetTitle: vi.fn(),
    onClearPaneTitle: vi.fn(),
    searchOpenRef: { current: false },
    searchStateRef: { current: { query: '', caseSensitive: false, regex: false } },
    macOptionAsAltRef: { current: 'false' }
  }
  return {
    deps,
    sendInput,
    terminalInput,
    dispose: () => {
      scope.remove()
    }
  }
}

describe('captured terminal shortcut sends', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('marks a captured shortcut send as interactive input', () => {
    const binding = { markShortcutTerminalInputSent: vi.fn() }
    const harness = createHarness(new Map([[1, binding]]))
    const hook = renderHook(() => useTerminalKeyboardShortcuts(harness.deps))

    harness.terminalInput.dispatchEvent(
      keyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        timeStamp: 10,
        shiftKey: true
      })
    )

    expect(harness.sendInput).toHaveBeenCalledTimes(1)
    expect(binding.markShortcutTerminalInputSent).toHaveBeenCalledTimes(1)
    hook.unmount()
    harness.dispose()
  })

  it('does not mark input for a pane binding replaced between capture and send', () => {
    // Why: the sender captures the binding, then re-reads it at send time — a rehomed
    // or reconnected pane must not have its redraw scheduling refreshed by the old one.
    const captured = { markShortcutTerminalInputSent: vi.fn() }
    const replacement = { markShortcutTerminalInputSent: vi.fn() }
    const bindings = new Map([[1, captured]])
    let reads = 0
    bindings.get = ((paneId: number) =>
      paneId === 1 ? (reads++ === 0 ? captured : replacement) : undefined) as never
    const harness = createHarness(bindings)
    const hook = renderHook(() => useTerminalKeyboardShortcuts(harness.deps))

    harness.terminalInput.dispatchEvent(
      keyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        timeStamp: 10,
        shiftKey: true
      })
    )

    expect(harness.sendInput).toHaveBeenCalledTimes(1)
    expect(captured.markShortcutTerminalInputSent).not.toHaveBeenCalled()
    expect(replacement.markShortcutTerminalInputSent).not.toHaveBeenCalled()
    hook.unmount()
    harness.dispose()
  })
})
