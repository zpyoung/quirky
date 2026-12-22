// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTerminalDocument } from './document/create-terminal-document'
import {
  installTerminalWindow,
  sendToDocument,
  stubViewport,
  terminalSurface,
  useDocumentListenerCleanup,
  useFrameClock,
  webviewTerminal
} from './terminal-webview-document.test-fixture'
import { TERMINAL_DOCUMENT_SCRIPT } from './terminal-webview-document-script.generated'
import { TERMINAL_DOCUMENT_MARKUP } from './terminal-webview-html'

describe('snapshot replacement ends the previous terminal scroll', () => {
  useDocumentListenerCleanup()
  const clock = useFrameClock()
  let scrolls: number[]
  let alternate: boolean
  let bridge: ReturnType<typeof installTerminalWindow>
  let oldSurface: HTMLElement
  let stopDocument: (() => void) | undefined

  const settle = () => clock.run(20)
  const inputs = () => bridge.ofType('terminal-input')
  const scrolled = () => (alternate ? inputs().length : scrolls.length)
  const longPresses = () => bridge.ofType('set-select-mode').filter((message) => message.enabled)
  const enableMouse = () => sendToDocument({ type: 'write', data: '\x1b[?1000h\x1b[?1006h' })
  const forgetOutput = () => {
    scrolls.length = 0
    bridge.clear()
  }

  function init(preserveScroll = false) {
    sendToDocument({
      type: 'init',
      cols: 40,
      rows: 24,
      initialData: alternate ? '\x1b[?1049h\x1b[?1000h\x1b[?1006h' : '',
      preserveScroll
    })
  }

  function touchPoints(type: string, points: Array<{ x: number; y: number }>) {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'touches', {
      value: points.map((point, identifier) => ({
        identifier,
        clientX: point.x,
        clientY: point.y,
        target: oldSurface
      }))
    })
    Object.defineProperty(event, 'timeStamp', { value: performance.now() })
    oldSurface.dispatchEvent(event)
  }

  function touch(type: string, y: number) {
    touchPoints(type, type === 'touchend' ? [] : [{ x: 40, y }])
  }

  function pinch(x1: number, x2: number, type: string) {
    touchPoints(type, [
      { x: x1, y: 300 },
      { x: x2, y: 300 }
    ])
  }

  function dragTo(y: number) {
    clock.advance(16)
    touch('touchmove', y)
  }

  function boot(program: boolean, disposable = false) {
    alternate = program
    document.body.innerHTML = TERMINAL_DOCUMENT_MARKUP
    if (disposable) {
      stopDocument = createTerminalDocument().stop
    } else {
      new Function(TERMINAL_DOCUMENT_SCRIPT)()
    }
    init()
    settle()
    oldSurface = terminalSurface()
    if (program) {
      enableMouse()
    }
    settle()
    forgetOutput()
  }

  function fling() {
    touch('touchstart', 400)
    for (let step = 1; step <= 4; step++) {
      dragTo(400 - step * 25)
      clock.tick()
    }
    touch('touchend', 300)
    clock.tick()
    expect(scrolled()).toBeGreaterThan(0)
    forgetOutput()
  }

  beforeEach(() => {
    scrolls = []
    alternate = false
    stopDocument = undefined
    stubViewport(381, 612)
    bridge = installTerminalWindow(() => {
      const buffer = {
        baseY: 1000,
        viewportY: 500,
        type: alternate ? 'alternate' : 'normal',
        cursorY: 0,
        length: 1000,
        getLine: () => undefined
      }
      return webviewTerminal({
        modes: { mouseTrackingMode: alternate ? 'vt200' : 'none' },
        buffer: { active: buffer },
        scrollLines(rows: number) {
          buffer.viewportY += rows
          scrolls.push(rows)
        },
        setViewportPixelOffset: () => true
      })
    })
  })

  afterEach(() => {
    stopDocument?.()
  })

  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true]
  ])(
    'does not coast into the replacement (program=%s, preserveScroll=%s)',
    (program, preserveScroll) => {
      boot(program)
      fling()
      init(preserveScroll)
      settle()
      expect(inputs()).toEqual([])
      expect(scrolls).toEqual([])
    }
  )

  it('drops an unpainted normal-buffer drag when the snapshot is replaced', () => {
    boot(false)
    touch('touchstart', 400)
    dragTo(360)
    expect(scrolls).toEqual([])
    init(true)
    settle()
    expect(scrolls).toEqual([])
  })

  it('ignores movement from a finger on the retired surface', () => {
    boot(false)
    touch('touchstart', 400)
    init(true)
    settle()
    dragTo(360)
    settle()
    touch('touchend', 360)
    settle()
    expect(scrolls).toEqual([])
  })

  it('cancels a pending long press when its terminal is replaced', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    boot(false)
    touch('touchstart', 400)
    init()
    settle()
    bridge.clear()
    vi.advanceTimersByTime(500)
    expect(longPresses()).toEqual([])
  })

  it('does not launch an old finger’s velocity after snapshot replacement', () => {
    boot(false)
    touch('touchstart', 400)
    dragTo(360)
    clock.tick()
    init(true)
    settle()
    scrolls.length = 0
    touch('touchend', 360)
    settle()
    expect(scrolls).toEqual([])
  })

  it('retires an unfinished pinch while allowing a new pinch after replay', () => {
    boot(false)
    pinch(40, 80, 'touchstart')
    pinch(30, 90, 'touchmove')
    init(true)
    settle()
    bridge.clear()
    touch('touchend', 300)
    expect(bridge.ofType('font-scale-changed')).toEqual([])

    oldSurface = terminalSurface()
    pinch(40, 80, 'touchstart')
    pinch(20, 100, 'touchmove')
    touch('touchend', 300)
    expect(bridge.ofType('font-scale-changed')).toHaveLength(1)
  })

  it('keeps long presses usable after repeated replacements', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    boot(false)
    touch('touchstart', 400)
    init(true)
    init()
    settle()
    bridge.clear()
    vi.advanceTimersByTime(500)
    expect(longPresses()).toEqual([])

    oldSurface = terminalSurface()
    touch('touchstart', 400)
    vi.advanceTimersByTime(500)
    expect(longPresses()).toHaveLength(1)
  })

  it.each(['coast', 'queued drag'])(
    'stops %s on dispose without affecting a later mount',
    (motion) => {
      boot(false, true)
      if (motion === 'coast') {
        fling()
      } else {
        touch('touchstart', 400)
        dragTo(360)
      }
      const stopPrevious = stopDocument
      if (!stopPrevious) {
        throw new Error('Disposable document did not start')
      }
      stopPrevious()
      forgetOutput()
      touch('touchend', 360)
      settle()
      expect(scrolls).toEqual([])
      expect(inputs()).toEqual([])

      boot(false, true)
      stopPrevious()
      fling()
      clock.tick()
      expect(scrolls.length).toBeGreaterThan(0)
    }
  )

  it('drops a pending long press on dispose', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    boot(false, true)
    touch('touchstart', 400)
    stopDocument?.()
    bridge.clear()
    vi.advanceTimersByTime(500)
    touch('touchend', 400)
    settle()
    expect(bridge.posted()).toEqual([])
  })

  it.each([false, true])('still accepts a new fling after replacement (program=%s)', (program) => {
    boot(program)
    fling()
    init()
    settle()
    oldSurface = terminalSurface()
    if (program) {
      enableMouse()
    }
    settle()
    forgetOutput()
    fling()
    for (let count = 0; count < 4; count++) {
      clock.tick()
    }
    expect(scrolled()).toBeGreaterThan(0)
  })
})
