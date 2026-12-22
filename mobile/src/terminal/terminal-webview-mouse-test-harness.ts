import { runInThisContext } from 'node:vm'
import { beforeEach, vi, type Mock } from 'vitest'
import {
  installTerminalWindow,
  sendToDocument,
  stubViewport,
  terminalSurface,
  useDocumentListenerCleanup,
  webviewTerminal
} from './terminal-webview-document.test-fixture'
import { TERMINAL_DOCUMENT_SCRIPT } from './terminal-webview-document-script.generated'
import { TERMINAL_DOCUMENT_MARKUP } from './terminal-webview-html'

type BufferState = { baseY: number; type: 'alternate' | 'normal'; viewportY: number }
type PointerEventType = 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel'
type PointerEventInit = {
  button?: number
  buttons?: number
  pointerType?: string
  x?: number
  y?: number
}

export const ESC = '\u001b'
export const DEFAULT_MOUSE_REPORT_RE = new RegExp(`${ESC}\\[M[\\s\\S]{3}`, 'g')

function dispatchPointer(type: PointerEventType, init: PointerEventInit = {}): void {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.x ?? 40,
    clientY: init.y ?? 60,
    button: init.button ?? 0,
    buttons: init.buttons ?? 0
  })
  // Why: happy-dom's PointerEvent init drops pointerType; grafting it onto a
  // MouseEvent exercises the same duck-typed reads the WebView handler does.
  Object.defineProperty(event, 'pointerType', { value: init.pointerType ?? 'mouse' })
  terminalSurface().dispatchEvent(event)
}

function mouseClick(x: number, y: number): void {
  dispatchPointer('pointerdown', { x, y, button: 0, buttons: 1 })
  dispatchPointer('pointerup', { x, y, button: 0, buttons: 0 })
}

function mouseDrag(x1: number, y1: number, x2: number, y2: number): void {
  dispatchPointer('pointerdown', { x: x1, y: y1, button: 0, buttons: 1 })
  const midX = Math.round((x1 + x2) / 2)
  const midY = Math.round((y1 + y2) / 2)
  dispatchPointer('pointermove', { x: midX, y: midY, button: 0, buttons: 1 })
  dispatchPointer('pointermove', { x: x2, y: y2, button: 0, buttons: 1 })
  dispatchPointer('pointerup', { x: x2, y: y2, button: 0, buttons: 0 })
}

/** The bundled document over a stub engine, driven by mouse, wheel and host frames. */
export function useTerminalMouseWebViewHarness() {
  let animationFrames: (() => void)[]
  let buffer: BufferState
  let bridge: ReturnType<typeof installTerminalWindow>
  let select: Mock<(col: number, row: number, len: number) => void>
  let scrollLines: Mock<(rows: number) => void>
  let terminals: ReturnType<typeof makeTerminal>[]

  function makeTerminal() {
    return webviewTerminal({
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
      select,
      scrollLines
    })
  }

  function runFrames(limit = Number.POSITIVE_INFINITY): void {
    for (let i = 0; i < limit && animationFrames.length > 0; i++) {
      animationFrames.shift()?.()
    }
  }

  function boot(initialData = ''): void {
    document.body.innerHTML = TERMINAL_DOCUMENT_MARKUP
    runInThisContext(TERMINAL_DOCUMENT_SCRIPT)
    sendToDocument({ type: 'init', cols: 40, rows: 24, initialData })
    // Why: init commits the replacement surface on the next animation frame.
    runFrames()
  }

  useDocumentListenerCleanup()
  beforeEach(() => {
    animationFrames = []
    buffer = { baseY: 0, type: 'normal', viewportY: 0 }
    select = vi.fn()
    scrollLines = vi.fn()
    terminals = []
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
      animationFrames.push(callback)
      return animationFrames.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    stubViewport(381, 612)
    bridge = installTerminalWindow(() => {
      const terminal = makeTerminal()
      terminals.push(terminal)
      return terminal
    })
  })

  return {
    activeTerminal: () => {
      const terminal = terminals.at(-1)
      if (!terminal) {
        throw new Error('terminal missing')
      }
      return terminal
    },
    terminalCount: () => terminals.length,
    boot,
    runFrames,
    setBuffer: (next: Partial<BufferState>) => Object.assign(buffer, next),
    showAlternateBuffer: () => {
      buffer.type = 'alternate'
    },
    clearPostedMessages: () => bridge.clear(),
    dispatchPointer,
    mouseClick,
    mouseDrag,
    postedMessages: () => bridge.posted(),
    selectionSpy: () => select,
    scrollLinesSpy: () => scrollLines,
    terminalInputBytes: () => bridge.inputBytes(),
    terminalSurface,
    writeLegacyMouseEncoding: () =>
      // Why: the document sends no mouse report until replayed bytes prove the encoding.
      sendToDocument({ type: 'write', data: `${ESC}[?1006l` })
  }
}
