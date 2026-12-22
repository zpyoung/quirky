import type { TerminalDocumentHost } from './document-host-seams'
import type { TerminalDocumentTerminal } from './document-terminal-shape'
import { TERMINAL_DOCUMENT_MARKUP } from '../terminal-webview-html/document-markup'

/**
 * The engine, as the shape the seam promises rather than as a cast.
 *
 * Every member is here because the type names it; the ones the start sequence and `init` actually
 * reach do something, and the rest answer in the shape their caller would read. The two the
 * assertions want are handed back beside the terminal — where `open` was called, and how many
 * times `dispose` was — so the double itself carries nothing the shape does not declare.
 *
 * Shared, because a second reader of the same seam would otherwise restate thirty members and the
 * two doubles would drift as the shape grows.
 */
export function terminalDocumentDouble() {
  let openedOn: HTMLElement | undefined
  let disposals = 0
  const terminal: TerminalDocumentTerminal = {
    cols: 80,
    rows: 24,
    options: { theme: {}, minimumContrastRatio: 3, fontSize: 13 },
    buffer: {
      active: {
        length: 1,
        viewportY: 0,
        baseY: 0,
        cursorY: 0,
        type: 'normal',
        getLine: () => undefined
      }
    },
    get element() {
      return openedOn
    },
    unicode: { activeVersion: '6', versions: [], register() {} },
    write(_data: string, callback?: () => void) {
      callback?.()
    },
    open(element: HTMLElement) {
      openedOn = element
    },
    loadAddon() {},
    attachCustomKeyEventHandler() {},
    onData: () => ({ dispose() {} }),
    onLineFeed: () => ({ dispose() {} }),
    onScroll: () => ({ dispose() {} }),
    onWriteParsed: () => ({ dispose() {} }),
    clear() {},
    reset() {},
    refresh() {},
    resize() {},
    selectAll() {},
    select() {},
    clearSelection() {},
    scrollLines() {},
    scrollToLine() {},
    scrollToBottom() {},
    dispose() {
      disposals += 1
    }
  }
  return { terminal, openedOn: () => openedOn, disposals: () => disposals }
}

type Cell = { width: number; height: number }

/**
 * A resizable grid whose laid-out cell the case supplies, given the font's size as a ratio of the
 * default 13px so it can scale as xterm's cells do.
 */
export function terminalGridDouble(
  size: { cols: number; rows: number },
  cellAt: (fontRatio: number) => Cell
) {
  const terminal = terminalDocumentDouble().terminal
  const grid = Object.assign(terminal, {
    ...size,
    _core: {
      _renderService: {
        get dimensions() {
          return { css: { cell: cellAt(grid.options.fontSize / 13) } }
        }
      }
    }
  })
  grid.resize = (cols: number, rows: number) => {
    grid.cols = cols
    grid.rows = rows
  }
  return grid
}

export const scaledCell =
  (base: Cell) =>
  (fontRatio: number): Cell => ({
    width: base.width * fontRatio,
    height: base.height * fontRatio
  })

/** One host element carrying the document's markup, as the page's mount plants it. */
export function plantDocumentHost(id = '') {
  const host = document.createElement('div')
  host.id = id
  host.innerHTML = TERMINAL_DOCUMENT_MARKUP
  document.body.appendChild(host)
  return host
}

/** Host seams that touch nothing outside the document, for a case to override. */
export function inertDocumentHost(overrides: TerminalDocumentHost = {}): TerminalDocumentHost {
  return {
    postToHost: () => {},
    hasEngine: () => true,
    installHostTransport: () => () => {},
    installErrorReporter: () => () => {},
    paintDocumentBackground: () => {},
    createUnicode11Addon: () => null,
    createWebglAddon: () => null,
    ...overrides
  }
}

export const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

export async function nextFrames(count: number) {
  for (let frame = 0; frame < count; frame++) {
    await nextFrame()
  }
}
