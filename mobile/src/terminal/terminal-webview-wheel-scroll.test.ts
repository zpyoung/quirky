// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { ESC, useTerminalMouseWebViewHarness } from './terminal-webview-mouse-test-harness'
import { sendToDocument } from './terminal-webview-document.test-fixture'

const CELL_HEIGHT = 15

describe('terminal WebView external pointer wheel scrolling', () => {
  const mouse = useTerminalMouseWebViewHarness()

  function wheel(deltaY: number, init: WheelEventInit = {}): WheelEvent {
    const event = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      clientX: 40,
      clientY: 60,
      deltaMode: 0,
      deltaY,
      ...init
    })
    if (init.ctrlKey) {
      // Why: happy-dom drops modifier flags from the WheelEvent init dict.
      Object.defineProperty(event, 'ctrlKey', { value: true })
    }
    mouse.terminalSurface().dispatchEvent(event)
    return event
  }

  function bootBuffer(type: 'alternate' | 'normal', scrollback = 0): void {
    mouse.setBuffer({ type, baseY: scrollback, viewportY: scrollback })
    mouse.boot()
  }

  // Alt-screen TUIs have no scrollback, so a wheel must reach the PTY as cursor keys.
  it('turns an alternate-screen wheel scroll into cursor keys (#6863, #8818)', () => {
    bootBuffer('alternate')
    expect(mouse.terminalCount()).toBe(1)
    wheel(3 * CELL_HEIGHT)
    expect(mouse.terminalInputBytes()).toBe(`${ESC}[B`.repeat(3))
  })

  it('sends application cursor keys when the TUI enabled DECCKM', () => {
    bootBuffer('alternate')
    Object.assign(mouse.activeTerminal().modes, { applicationCursorKeysMode: true })
    wheel(-2 * CELL_HEIGHT)
    expect(mouse.terminalInputBytes()).toBe(`${ESC}OA`.repeat(2))
  })

  it('reports the wheel as mouse tracking bytes when the TUI asked for them', () => {
    bootBuffer('alternate')
    mouse.activeTerminal().modes.mouseTrackingMode = 'any'
    sendToDocument({ type: 'write', data: `${ESC}[?1006l` })
    wheel(CELL_HEIGHT)
    // Default (non-SGR) encoding: wheel-down is 'a', then two cell bytes set by the fit scale.
    const bytes = mouse.terminalInputBytes()
    expect(bytes.slice(0, 4)).toBe(`${ESC}[Ma`)
    expect(bytes).toHaveLength(6)
    expect(bytes.charCodeAt(4)).toBeGreaterThanOrEqual(33)
    expect(bytes.charCodeAt(5)).toBeGreaterThanOrEqual(33)
  })

  it('scrolls normal-buffer scrollback from a wheel instead of leaving it frozen', () => {
    bootBuffer('normal', 20)
    wheel(-3 * CELL_HEIGHT)
    mouse.runFrames(4)
    expect(mouse.scrollLinesSpy()).toHaveBeenCalledWith(-3)
  })

  it('converts line-mode deltas that Android reports for external mouse wheels', () => {
    bootBuffer('alternate')
    wheel(2, { deltaMode: 1 })
    expect(mouse.terminalInputBytes()).toBe(`${ESC}[B`.repeat(2))
  })

  it('swallows a trackpad pinch instead of firing cursor keys at the TUI', () => {
    bootBuffer('alternate')
    const event = wheel(3 * CELL_HEIGHT, { ctrlKey: true })
    expect(mouse.terminalInputBytes()).toBe('')
    expect(event.defaultPrevented).toBe(true)
  })

  it('claims the wheel so xterm does not double-apply it', () => {
    bootBuffer('normal', 20)
    expect(wheel(-CELL_HEIGHT).defaultPrevented).toBe(true)
  })

  it('clears fractional wheel state when the terminal is recreated', () => {
    bootBuffer('alternate')
    wheel(CELL_HEIGHT - 1)
    sendToDocument({ type: 'init', cols: 40, rows: 24, initialData: '' })
    mouse.runFrames(4)
    wheel(1)
    expect(mouse.terminalInputBytes()).toBe('')
  })
})
