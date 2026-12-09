// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDeferred } from './pty-connection-test-async'
import { installIpcPtyWindow, restorePtySpecWindow } from './pty-transport-test-harness'
import type { PtyTransport } from './pty-transport-types'
import {
  isTerminalPanePasteFocusCurrent,
  isTerminalPanePasteTargetCurrent
} from './terminal-paste-target-state'

function makeTransport(options: { connected?: boolean; ptyId?: string } = {}) {
  return {
    getPtyId: () => options.ptyId ?? 'pty-1',
    isConnected: () => options.connected ?? true
  }
}

function makePaneContainer(...children: Element[]): HTMLElement {
  const pane = document.createElement('div')
  pane.append(...children)
  return pane
}

function makeTerminalInput(): HTMLElement {
  const input = document.createElement('textarea')
  input.classList.add('xterm-helper-textarea')
  return input
}

describe('mounted terminal paste target', () => {
  const transport = makeTransport()
  const mounted = {
    manager: { getPanes: () => [{ id: 1, leafId: 'leaf-1' }] },
    paneTransports: new Map([[1, transport]]),
    paneId: 1,
    leafId: 'leaf-1',
    transport,
    ptyId: 'pty-1'
  }

  it('accepts the same mounted pane, transport, and PTY identity', () => {
    expect(isTerminalPanePasteTargetCurrent(mounted)).toBe(true)
  })

  it('rejects stale pane identity before paste execution can write', () => {
    expect(
      isTerminalPanePasteTargetCurrent({
        ...mounted,
        manager: { getPanes: () => [{ id: 1, leafId: 'new-leaf' }] }
      })
    ).toBe(false)
  })

  it('rejects replaced transports and changed PTY ids', () => {
    expect(
      isTerminalPanePasteTargetCurrent({
        ...mounted,
        paneTransports: new Map([[1, makeTransport()]])
      })
    ).toBe(false)
    const rebound = makeTransport({ ptyId: 'pty-2' })
    expect(
      isTerminalPanePasteTargetCurrent({
        ...mounted,
        paneTransports: new Map([[1, rebound]]),
        transport: rebound
      })
    ).toBe(false)
  })

  it('rejects disconnected or unavailable targets', () => {
    const disconnected = makeTransport({ connected: false })
    expect(
      isTerminalPanePasteTargetCurrent({
        ...mounted,
        paneTransports: new Map([[1, disconnected]]),
        transport: disconnected
      })
    ).toBe(false)
    expect(
      isTerminalPanePasteTargetCurrent({
        ...mounted,
        manager: null,
        paneTransports: new Map(),
        transport: undefined,
        ptyId: null
      })
    ).toBe(false)
  })
})

describe('isTerminalPanePasteTargetCurrent', () => {
  const originalWindow = globalThis.window
  const manager = { getPanes: () => [{ id: 1, leafId: 'leaf-1' }] }

  beforeEach(() => {
    vi.resetModules()
    installIpcPtyWindow(originalWindow, {})
  })

  afterEach(() => {
    restorePtySpecWindow(originalWindow)
  })

  const isCurrent = (transport: PtyTransport, ptyId: string | null): boolean =>
    isTerminalPanePasteTargetCurrent({
      manager,
      paneTransports: new Map([[1, transport]]),
      paneId: 1,
      leafId: 'leaf-1',
      transport,
      ptyId
    })

  it('accepts a paste into a starting terminal that holds typed input until it connects', async () => {
    const spawn = createDeferred<{ id: string }>()
    vi.mocked(window.api.pty.spawn).mockReturnValue(spawn.promise)
    const { createIpcPtyTransport } = await import('./pty-transport')
    const transport = createIpcPtyTransport({ bufferInputUntilConnect: true })

    const connecting = transport.connect({ url: '', callbacks: {} })
    expect(isCurrent(transport, null)).toBe(true)

    spawn.resolve({ id: 'pty-1' })
    await connecting
    expect(isCurrent(transport, null)).toBe(true)
    expect(isCurrent(transport, 'pty-1')).toBe(true)
    expect(isCurrent(transport, 'pty-0')).toBe(false)

    transport.disconnect()
    expect(isCurrent(transport, null)).toBe(false)
  })
})

describe('terminal paste focus', () => {
  it('keeps keyboard-owned paste current while the dispatch element still has focus', () => {
    const terminalInput = makeTerminalInput()
    const paneContainer = makePaneContainer(terminalInput)

    expect(
      isTerminalPanePasteFocusCurrent({
        requireSameFocusedElement: true,
        activeElementAtDispatch: terminalInput,
        paneContainer,
        activeElement: terminalInput
      })
    ).toBe(true)
  })

  it.each([
    { tag: 'input', keepsPaste: false, outcome: 'rejects' },
    { tag: 'button', keepsPaste: true, outcome: 'keeps' }
  ])(
    '$outcome keyboard-owned paste after focus moves to an outside $tag',
    ({ tag, keepsPaste }) => {
      const terminalInput = makeTerminalInput()
      const paneContainer = makePaneContainer(terminalInput)

      expect(
        isTerminalPanePasteFocusCurrent({
          requireSameFocusedElement: true,
          activeElementAtDispatch: terminalInput,
          paneContainer,
          activeElement: document.createElement(tag)
        })
      ).toBe(keepsPaste)
    }
  )

  it('keeps keyboard-owned paste current across transient document blur', () => {
    const terminalInput = makeTerminalInput()
    const paneContainer = makePaneContainer(terminalInput)

    expect(
      isTerminalPanePasteFocusCurrent({
        requireSameFocusedElement: true,
        activeElementAtDispatch: terminalInput,
        paneContainer,
        activeElement: document.body
      })
    ).toBe(true)
  })

  it('keeps keyboard-owned paste current when xterm replaces its helper textarea', () => {
    const originalTerminalInput = makeTerminalInput()
    const replacementTerminalInput = makeTerminalInput()
    const paneContainer = makePaneContainer(originalTerminalInput, replacementTerminalInput)

    expect(
      isTerminalPanePasteFocusCurrent({
        requireSameFocusedElement: true,
        activeElementAtDispatch: originalTerminalInput,
        paneContainer,
        activeElement: replacementTerminalInput
      })
    ).toBe(true)
  })

  it('rejects keyboard-owned paste when focus moves to a text input in the pane', () => {
    const terminalInput = makeTerminalInput()
    const searchInput = document.createElement('input')
    const paneContainer = makePaneContainer(terminalInput, searchInput)

    expect(
      isTerminalPanePasteFocusCurrent({
        requireSameFocusedElement: true,
        activeElementAtDispatch: terminalInput,
        paneContainer,
        activeElement: searchInput
      })
    ).toBe(false)
  })

  it('does not require focus continuity for programmatic terminal paste', () => {
    const terminalInput = makeTerminalInput()
    const otherInput = document.createElement('input')
    const paneContainer = makePaneContainer(terminalInput)

    expect(
      isTerminalPanePasteFocusCurrent({
        requireSameFocusedElement: false,
        activeElementAtDispatch: terminalInput,
        paneContainer,
        activeElement: otherInput
      })
    ).toBe(true)
  })
})
