// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  installTerminalWindow,
  runBundledDocument,
  sendToDocument,
  stubViewport,
  useDocumentListenerCleanup,
  webviewTerminal
} from './terminal-webview-document.test-fixture'

function dispatchInit(cols: number, initialData: string): void {
  sendToDocument({ type: 'init', cols, rows: 40, initialData })
}

describe('terminal WebView init surface replacement', () => {
  let animationFrames: Array<() => void>
  let terminalOptions: object[]
  let terminals: { disposed: boolean }[]
  let writeCallbacks: Array<() => void>
  let writes: string[]

  function makeTerminal() {
    const dimensions = { css: { cell: { width: 8, height: 15 } } }
    const state = { disposed: false }
    terminals.push(state)
    return webviewTerminal({
      cols: 80,
      _core: {
        _renderService: {
          get dimensions() {
            if (state.disposed) {
              throw new Error('Renderer dimensions are unavailable after terminal disposal')
            }
            return dimensions
          }
        }
      },
      write(data: string, callback?: () => void) {
        writes.push(data)
        if (callback) {
          writeCallbacks.push(callback)
        }
      },
      dispose() {
        state.disposed = true
      }
    })
  }

  useDocumentListenerCleanup()
  beforeEach(() => {
    animationFrames = []
    terminalOptions = []
    terminals = []
    writeCallbacks = []
    writes = []
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
      animationFrames.push(callback)
      return animationFrames.length
    })
    stubViewport(381, 612)
    installTerminalWindow((options) => {
      terminalOptions.push(options)
      return makeTerminal()
    })
    runBundledDocument()
  })

  it("keeps xterm's inactive cursor visible across replacement surfaces", () => {
    dispatchInit(120, 'desktop')
    dispatchInit(51, 'phone-resize')
    dispatchInit(51, 'phone-scrollback')

    expect(terminalOptions).toHaveLength(3)
    for (const options of terminalOptions) {
      expect(options).toMatchObject({
        cursorStyle: 'bar',
        cursorInactiveStyle: 'block',
        showCursorImmediately: true
      })
    }
  })

  it('grounds the initial replay without clearing the host live pen', () => {
    dispatchInit(80, '\x1b[1mBOLD-RUN-LEFT-OPEN')
    animationFrames.shift()?.()

    expect(writes).toEqual(['\x1b[0m\x1b[1mBOLD-RUN-LEFT-OPEN'])
  })

  it('commits only the newest surface when phone-fit init calls overlap', () => {
    // Why: restored terminals can receive desktop scrollback, a phone resize,
    // and phone scrollback before any xterm replay callback has completed.
    dispatchInit(120, 'desktop')
    animationFrames.shift()?.()
    dispatchInit(51, 'phone-resize')
    animationFrames.shift()?.()
    dispatchInit(51, 'phone-scrollback')
    animationFrames.shift()?.()

    expect(terminals).toHaveLength(3)
    expect(writeCallbacks).toHaveLength(3)
    writeCallbacks[2]?.()
    writeCallbacks[0]?.()
    writeCallbacks[1]?.()

    const surfaces = document.querySelectorAll('#terminal-container > div')
    expect(surfaces).toHaveLength(1)
    expect(surfaces[0]?.id).toBe('terminal-surface')
    expect((surfaces[0] as HTMLElement).style.visibility).toBe('visible')
    expect(terminals.map((terminal) => terminal.disposed)).toEqual([true, true, false])
  })
})
