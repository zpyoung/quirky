// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { laidOutCellBox, reportLaidOutCellBox } from './laid-out-cell-box'
import { createTerminalDocumentScope, type TerminalDocumentScope } from './document-scope'
import { startTerminalDocument, stopTerminalDocument } from './create-terminal-document'
import type { TerminalDocumentHost } from './document-host-seams'
import { fontPxForScale } from './text-scaling'
import {
  nextFrame,
  terminalDocumentDouble,
  terminalGridDouble
} from './document-terminal-double.test-support'
import { handleMsg } from './host-message-router'
import { TERMINAL_DOCUMENT_MARKUP } from '../terminal-webview-html/document-markup'

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('laidOutCellBox', () => {
  function scopeWithCell(
    cell: { width: number; height: number },
    fontSize: number,
    posted: Record<string, unknown>[] = []
  ) {
    const scope = createTerminalDocumentScope({ postToHost: (message) => posted.push(message) })
    scope.currentTextScale = 1.25
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader touches only cols, rows, options.fontSize and _core's render dimensions.
    scope.term = {
      cols: 55,
      rows: 47,
      options: { fontSize },
      _core: { _renderService: { dimensions: { css: { cell } } } }
    } as unknown as typeof scope.term
    return scope
  }

  it('reads the box xterm laid out at the current text scale, with its grid', () => {
    const scope = scopeWithCell({ width: 29 / 3, height: 21 }, fontPxForScale(1.25))
    expect(laidOutCellBox(scope)).toEqual({
      cellBox: { fontScale: 1.25, cellWidth: 29 / 3, cellHeight: 21 },
      cols: 55,
      rows: 47
    })
  })

  it('tells the host each new box once, and refits only a box that changed at a kept grid', () => {
    const posted: Record<string, unknown>[] = []
    const cell = { width: 29 / 3, height: 21 }
    const scope = scopeWithCell(cell, fontPxForScale(1.25), posted)
    reportLaidOutCellBox(scope)
    reportLaidOutCellBox(scope)
    // A new grid with the same box tells the host nothing; the document holds that grid.
    Object.assign(scope.term!, { cols: 50 })
    reportLaidOutCellBox(scope)
    cell.width = 9.75
    reportLaidOutCellBox(scope)
    expect(posted).toEqual([
      {
        type: 'cell-box',
        cellBox: { fontScale: 1.25, cellWidth: 29 / 3, cellHeight: 21 },
        refit: false
      },
      {
        type: 'cell-box',
        cellBox: { fontScale: 1.25, cellWidth: 9.75, cellHeight: 21 },
        refit: true
      }
    ])
  })
})

describe('a started document', () => {
  /** A document whose engine builds grids with a cell that follows the font, and every notify. */
  function started(host: TerminalDocumentHost = {}) {
    document.body.innerHTML = TERMINAL_DOCUMENT_MARKUP
    const cell = { width: 23 / 3, height: 15 }
    const renderListeners: (() => void)[] = []
    const built: { options: Record<string, unknown> }[] = []
    const createTerminal = (options: Record<string, unknown>) => {
      const terminal = terminalGridDouble(
        { cols: Number(options.cols), rows: Number(options.rows) },
        (ratio) => ({ width: cell.width * ratio, height: cell.height * ratio })
      )
      const grid = Object.assign(terminal, {
        options: { ...terminal.options, fontSize: Number(options.fontSize) },
        onRender: (listener: () => void) => {
          renderListeners.push(listener)
          return { dispose() {} }
        }
      })
      built.push({ options })
      return grid
    }
    const posted: Record<string, unknown>[] = []
    const scope = createTerminalDocumentScope({
      installHostTransport: () => () => {},
      hasEngine: () => true,
      createTerminal,
      postToHost: (message) => posted.push(message),
      ...host
    })
    startTerminalDocument(scope)
    const render = () => renderListeners.forEach((listener) => listener())
    const init = () =>
      handleMsg(scope, { type: 'init', cols: 55, rows: 47, initialData: '', preserveScroll: false })
    return { scope, cell, posted, render, built, init }
  }

  async function untilReady(posted: Record<string, unknown>[]) {
    for (let frame = 0; frame < 30 && !posted.some((m) => m.type === 'ready'); frame++) {
      await nextFrame()
    }
  }
  const boxes = (posted: Record<string, unknown>[]) =>
    posted.filter((m) => m.type === 'cell-box').map((m) => m.cellBox)
  const refits = (posted: Record<string, unknown>[]) =>
    posted.filter((m) => m.type === 'cell-box').map((m) => m.refit)
  const reflowTo = (scope: TerminalDocumentScope, cols: number) =>
    handleMsg(scope, { type: 'reflow', cols, rows: 47 })

  /** A case over one started document, which is stopped however the case ends. */
  function itStarted(
    name: string,
    run: (document: ReturnType<typeof started>) => void | Promise<void>,
    host: TerminalDocumentHost = {}
  ) {
    it(name, async () => {
      const running = started(host)
      try {
        await run(running)
      } finally {
        stopTerminalDocument(running.scope)
      }
    })
  }

  /** The same, with the first init already replayed. */
  function itReady(
    name: string,
    run: (document: ReturnType<typeof started>) => void | Promise<void>
  ) {
    itStarted(name, async (running) => {
      running.init()
      await untilReady(running.posted)
      await run(running)
    })
  }

  itStarted('takes the frame the app laid out from init, resize and reflow', ({ scope }) => {
    handleMsg(scope, {
      type: 'init',
      cols: 55,
      rows: 47,
      initialData: '',
      preserveScroll: false,
      frame: { width: 427.5, height: 710 }
    })
    expect(scope.hostFrame).toEqual({ width: 427.5, height: 710 })
  })

  itStarted(
    'reports ready with the box its own terminal laid out, at the app text scale',
    ({ posted, built }) => {
      expect(built).toHaveLength(1)
      expect(built[0].options.fontSize).toBe(fontPxForScale(1.25))
      expect(posted[0]).toEqual({
        type: 'web-ready',
        cellBox: { fontScale: 1.25, cellWidth: (23 / 3) * (16 / 13), cellHeight: 15 * (16 / 13) }
      })
    },
    { start: () => ({ textScale: 1.25, shown: true }) }
  )

  it('leaves no live terminal when opening the one it builds before ready throws', () => {
    const double = terminalDocumentDouble()
    double.terminal.open = () => {
      throw new Error('no surface')
    }
    const { scope, posted } = started({ createTerminal: () => double.terminal })
    try {
      expect(scope.term).toBeNull()
      expect(double.disposals()).toBe(1)
      expect(posted[0]).toEqual({ type: 'web-ready', cellBox: null })
    } finally {
      stopTerminalDocument(scope)
    }
  })

  itStarted(
    'builds nothing before ready for a view hidden when it mounted, and reports no box',
    ({ posted, built }) => {
      expect(built).toHaveLength(0)
      expect(posted[0]).toEqual({ type: 'web-ready', cellBox: null })
    },
    { start: () => ({ textScale: 1, shown: false }) }
  )

  itStarted(
    'reuses that terminal for the first init, so an open builds one xterm',
    async ({ scope, posted, built, init }) => {
      const prepared = scope.term
      init()
      await untilReady(posted)
      expect(built).toHaveLength(1)
      expect(scope.term).toBe(prepared)
      expect(scope.term?.cols).toBe(55)
      expect(scope.term?.rows).toBe(47)
    }
  )

  itStarted(
    'keeps the terminal built before ready out of sight until the first init has replayed',
    async ({ scope, posted, init }) => {
      // Hidden, not removed from layout: the box is measured and reported while out of sight.
      expect(scope.surface?.style.visibility).toBe('hidden')
      expect(scope.surface?.style.display).toBe('')
      expect(posted[0]).toEqual({
        type: 'web-ready',
        cellBox: { fontScale: 1, cellWidth: 23 / 3, cellHeight: 15 }
      })
      init()
      expect(scope.surface?.style.visibility).toBe('hidden')
      await untilReady(posted)
      expect(scope.surface?.style.visibility).toBe('')
      // The box is the ready's own at the init's grid, which the app already holds.
      expect(posted.filter((message) => message.type === 'cell-box')).toEqual([])
    }
  )

  itStarted('reports a paused renderer at ready, before ready itself', async (running) => {
    const { cell, posted, init } = running
    // The DOM renderer's box at the init's grid, which the paused renderer has not drawn yet.
    cell.width = 7.8
    init()
    await untilReady(posted)
    const types = posted.map((m) => m.type)
    expect(types.indexOf('cell-box')).toBeGreaterThan(-1)
    expect(types.indexOf('cell-box')).toBeLessThan(types.indexOf('ready'))
    expect(boxes(posted)).toEqual([{ fontScale: 1, cellWidth: 7.8, cellHeight: 15 }])
  })

  // xterm updates its cell box synchronously when fontSize is set, and onRender fires after the
  // rows it redrew, so the next render reads the new box at the new scale.
  itReady(
    'reports a text-size change on the render after it, not when the font is set',
    ({ scope, posted, render }) => {
      const reported = boxes(posted).length
      handleMsg(scope, { type: 'set-font-scale', fontScale: 1.25 })
      expect(boxes(posted)).toHaveLength(reported)
      render()
      expect(boxes(posted).at(-1)).toEqual({
        fontScale: 1.25,
        cellWidth: (23 / 3) * (16 / 13),
        cellHeight: 15 * (16 / 13)
      })
    }
  )

  itReady('reports a renderer swap after context loss on the next render', (running) => {
    const { cell, posted, render } = running
    cell.width = 7.8
    render()
    expect(boxes(posted).at(-1)).toEqual({ fontScale: 1, cellWidth: 7.8, cellHeight: 15 })
  })

  itStarted(
    "refits a DOM first init once, and not again on the refit's own report",
    async (run) => {
      const { scope, cell, posted, render, init } = run
      // The terminal built before ready laid its box out at 80x24; the DOM renderer's follows cols.
      cell.width = 7.8
      init()
      await untilReady(posted)
      expect(refits(posted)).toEqual([true])
      cell.width = 7.9
      reflowTo(scope, 54)
      render()
      expect(refits(posted)).toEqual([true, false])
    }
  )

  itReady(
    'never refits a box that came with a new grid, so the DOM renderer cannot loop',
    ({ scope, cell, posted, render }) => {
      for (const [cols, width] of [
        [50, 7.9],
        [55, 7.8],
        [54, 8]
      ]) {
        cell.width = width
        reflowTo(scope, cols)
        render()
      }
      expect(refits(posted)).toEqual([false, false, false])
    }
  )

  itReady(
    'refits a renderer swap at a grid applied in place',
    ({ scope, cell, posted, render }) => {
      // A width change applied in place: the WebGL box is unchanged, so nothing is told.
      reflowTo(scope, 50)
      render()
      expect(refits(posted)).toEqual([])
      // WebGL context lost: the DOM fallback lays out a new box at the same grid.
      cell.width = 7.8
      render()
      expect(refits(posted)).toEqual([true])
    }
  )

  itReady('refits a re-init at the same grid with a different renderer', async (running) => {
    const { cell, posted, init } = running
    posted.length = 0
    cell.width = 7.8
    init()
    await untilReady(posted)
    expect(refits(posted)).toEqual([true])
  })
})
