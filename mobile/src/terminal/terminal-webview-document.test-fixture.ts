import { afterEach, beforeEach, vi } from 'vitest'
import { terminalDocumentDouble } from './document/document-terminal-double.test-support'
import { TERMINAL_DOCUMENT_SCRIPT } from './terminal-webview-document-script.generated'
import { TERMINAL_DOCUMENT_MARKUP } from './terminal-webview-html'

/** Takes back every window/document listener a case's documents installed, then all stubs. */
export function useDocumentListenerCleanup(): void {
  beforeEach(() => {
    vi.spyOn(window, 'addEventListener')
    vi.spyOn(document, 'addEventListener')
  })
  afterEach(() => {
    for (const [type, listener, options] of vi.mocked(window.addEventListener).mock.calls) {
      window.removeEventListener(type, listener, options)
    }
    for (const [type, listener, options] of vi.mocked(document.addEventListener).mock.calls) {
      document.removeEventListener(type, listener, options)
    }
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
}

/** Animation frames and both clocks, advanced only by the case. */
export function useFrameClock() {
  const frames = new Map<number, FrameRequestCallback>()
  let nextId = 1
  let now = 1_000
  beforeEach(() => {
    frames.clear()
    nextId = 1
    now = 1_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = nextId++
      frames.set(id, callback)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  })
  const tick = () => {
    now += 16
    for (const [id, callback] of Array.from(frames)) {
      if (frames.delete(id)) {
        callback(now)
      }
    }
  }
  return {
    advance: (ms: number) => {
      now += ms
    },
    tick,
    /** Up to `count` frames, stopping once none is pending. */
    run: (count: number) => {
      for (let i = 0; i < count && frames.size > 0; i++) {
        tick()
      }
    }
  }
}

export function stubViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true })
}

/** A 40x24 grid of 8x15 cells, with the members a case drives overridden. */
export function webviewTerminal<Overrides extends object>(overrides: Overrides) {
  const terminal = {
    ...terminalDocumentDouble().terminal,
    cols: 40,
    rows: 24,
    modes: { mouseTrackingMode: 'none' },
    _core: { _renderService: { dimensions: { css: { cell: { width: 8, height: 15 } } } } },
    element: undefined as HTMLElement | undefined,
    getSelection: () => '',
    open(surface: HTMLElement) {
      terminal.element = surface
    },
    resize(cols: number, rows: number) {
      terminal.cols = cols
      terminal.rows = rows
    },
    ...overrides
  }
  return terminal
}

/** The two globals the WebView's HTML declares before the document script runs. */
export function installTerminalWindow(createTerminal: (options: object) => object) {
  const postMessage = vi.fn<(data: string) => void>()
  Object.assign(window, {
    Terminal: function (options: object) {
      return createTerminal(options)
    },
    ReactNativeWebView: { postMessage }
  })
  const posted = (): Record<string, unknown>[] =>
    postMessage.mock.calls.map(([raw]) => JSON.parse(raw))
  const ofType = (type: string) => posted().filter((message) => message.type === type)
  return {
    posted,
    ofType,
    clear: () => postMessage.mockClear(),
    inputBytes: () =>
      ofType('terminal-input')
        .map((message) => String(message.bytes ?? ''))
        .join('')
  }
}

export function sendToDocument(message: Record<string, unknown>): void {
  window.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }))
}

/** Plants the document's markup and runs the bundle the WebView loads, as the WebView runs it. */
export function runBundledDocument(): void {
  document.body.innerHTML = TERMINAL_DOCUMENT_MARKUP
  new Function(TERMINAL_DOCUMENT_SCRIPT)()
}

export function terminalSurface(): HTMLElement {
  const surface = document.getElementById('terminal-surface')
  if (!surface) {
    throw new Error('terminal surface missing')
  }
  return surface
}

/** Dispatched on the surface, so its own scroll handlers see the touch as on a device. */
export function surfaceTouch(
  type: string,
  points: { x: number; y: number }[],
  surface = terminalSurface()
): void {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'touches', {
    value: points.map((point, identifier) => ({
      identifier,
      clientX: point.x,
      clientY: point.y,
      target: surface
    }))
  })
  surface.dispatchEvent(event)
}
