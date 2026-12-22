// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTerminalDocument } from './document/create-terminal-document'
import {
  installTerminalWindow,
  runBundledDocument,
  sendToDocument,
  stubViewport,
  surfaceTouch,
  useDocumentListenerCleanup,
  useFrameClock,
  webviewTerminal
} from './terminal-webview-document.test-fixture'
import { TERMINAL_DOCUMENT_MARKUP } from './terminal-webview-html'

// 40 cols of 8px cells fit a 381px viewport unscaled, so one row is 15 screen px.
const FRAME_MS = 16
const ESC_ARROW_DOWN = '\u001b[B'

describe('terminal WebView touch scrolling', () => {
  useDocumentListenerCleanup()
  const clock = useFrameClock()

  let buffer: { baseY: number; type: 'alternate' | 'normal'; viewportY: number }
  let bridge: ReturnType<typeof installTerminalWindow>
  let scrollLines: ReturnType<typeof vi.fn<(lines: number) => void>>
  let stopDocument: (() => void) | undefined

  beforeEach(() => {
    buffer = { baseY: 500, type: 'normal', viewportY: 100 }
    scrollLines = vi.fn()
    stubViewport(381, 612)
    bridge = installTerminalWindow(() =>
      webviewTerminal({
        buffer: {
          active: {
            get baseY() {
              return buffer.baseY
            },
            get type() {
              return buffer.type
            },
            get viewportY() {
              return buffer.viewportY
            },
            cursorY: 0,
            length: 1,
            getLine: () => undefined
          }
        },
        scrollLines
      })
    )
  })

  afterEach(() => {
    stopDocument?.()
    stopDocument = undefined
  })

  function boot(importedDocument = false): void {
    if (importedDocument) {
      document.body.innerHTML = TERMINAL_DOCUMENT_MARKUP
      const terminalDocument = createTerminalDocument()
      stopDocument = () => terminalDocument.stop()
    } else {
      runBundledDocument()
    }
    sendToDocument({ type: 'init', cols: 40, rows: 24, initialData: '' })
    // Why: init commits the replacement surface on the next animation frame.
    clock.run(8)
  }

  function bootAlternate(): void {
    buffer = { baseY: 0, type: 'alternate', viewportY: 0 }
    boot()
  }

  const touch = (type: string, y: number) => surfaceTouch(type, [{ x: 40, y }])
  const lift = () => surfaceTouch('touchend', [])
  const cancel = () => surfaceTouch('touchcancel', [])

  /** A finger moving up the screen, one touchmove per frame; returns where it ended. */
  function dragUp(fromY: number, stepPx: number, steps: number): number {
    let y = fromY
    for (let i = 0; i < steps; i++) {
      y -= stepPx
      clock.advance(FRAME_MS)
      touch('touchmove', y)
      clock.run(1)
    }
    return y
  }

  /** A finger put down and dragged up 100px over five frames, still touching. */
  function dragFiveSteps(): void {
    touch('touchstart', 400)
    dragUp(400, 20, 5)
  }

  const scrolledRows = () => scrollLines.mock.calls.reduce((total, [lines]) => total + lines, 0)

  function expectNothingScrolled(): void {
    expect(scrolledRows()).toBe(0)
    expect(bridge.inputBytes()).toBe('')
  }

  it('scrolls scrollback for a drag slower than one pixel per frame', () => {
    boot()
    touch('touchstart', 400)
    dragUp(400, 0.5, 200)
    // 100px of travel over 15px rows.
    expect(scrolledRows()).toBe(6)
  })

  it('carries the sub-row remainder of a fast drag into the next move', () => {
    boot()
    touch('touchstart', 400)
    const y = dragUp(400, 100, 1)
    expect(scrolledRows()).toBe(6)
    // 10px left over from the first move plus 5px more is one more row.
    dragUp(y, 5, 1)
    expect(scrolledRows()).toBe(7)
  })

  it('coasts when the finger lifts mid-drag', () => {
    boot()
    dragFiveSteps()
    const rowsWhileTouching = scrolledRows()
    lift()
    clock.run(30)
    expect(scrolledRows()).toBeGreaterThan(rowsWhileTouching)
  })

  it('does not coast when the finger rested before lifting', () => {
    boot()
    dragFiveSteps()
    const rowsWhileTouching = scrolledRows()
    clock.advance(500)
    lift()
    clock.run(30)
    expect(scrolledRows()).toBe(rowsWhileTouching)
  })

  it('does not send a resting finger’s momentum to an alternate-screen app', () => {
    bootAlternate()
    dragFiveSteps()
    const bytesWhileTouching = bridge.inputBytes()
    expect(bytesWhileTouching).toContain(ESC_ARROW_DOWN)
    clock.advance(500)
    lift()
    clock.run(30)
    expect(bridge.inputBytes()).toBe(bytesWhileTouching)
  })

  it('drops an uncommitted scroll when a second finger starts a pinch', () => {
    boot()
    touch('touchstart', 400)
    clock.advance(FRAME_MS)
    touch('touchmove', 380)
    surfaceTouch('touchstart', [
      { x: 40, y: 380 },
      { x: 140, y: 380 }
    ])
    clock.run(1)
    lift()
    clock.run(30)
    expectNothingScrolled()
  })

  it('drops queued scroll and velocity when the platform cancels a touch', () => {
    boot()
    touch('touchstart', 400)
    clock.advance(FRAME_MS)
    touch('touchmove', 320)
    cancel()
    lift()
    clock.run(30)
    expectNothingScrolled()
    touch('touchstart', 320)
    lift()
    expect(bridge.ofType('terminal-tap')).toHaveLength(1)
  })

  it('does not send cancelled momentum to an alternate-screen app', () => {
    bootAlternate()
    dragFiveSteps()
    const bytesBeforeCancel = bridge.inputBytes()
    expect(bytesBeforeCancel).toContain(ESC_ARROW_DOWN)
    cancel()
    lift()
    clock.run(30)
    expect(bridge.inputBytes()).toBe(bytesBeforeCancel)
  })

  it('retires queued scroll and momentum when the document is disposed', () => {
    boot(true)
    touch('touchstart', 400)
    clock.advance(FRAME_MS)
    touch('touchmove', 320)
    lift()
    stopDocument?.()
    clock.run(30)
    expectNothingScrolled()
  })

  it('retires subthreshold scroll velocity when a long press enters selection', () => {
    boot()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    touch('touchstart', 400)
    clock.advance(480)
    touch('touchmove', 399.5)
    clock.advance(19)
    touch('touchmove', 391.5)
    clock.advance(1)
    vi.advanceTimersByTime(500)
    expect(bridge.ofType('set-select-mode').some((message) => message.enabled)).toBe(true)

    lift()
    clock.run(30)
    expectNothingScrolled()
  })
})
