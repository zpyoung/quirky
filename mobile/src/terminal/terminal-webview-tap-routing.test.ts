// @vitest-environment happy-dom
// Exercises the in-WebView touch dispatcher end-to-end: a surface tap on a
// printed http(s) URL must post an `open-url` message (which RN routes to the
// in-app/phone browser). Regression guard for taps that jitter a few pixels —
// those were being swallowed because the tap shared the long-press slop gate.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  installTerminalWindow,
  runBundledDocument,
  sendToDocument,
  stubViewport,
  surfaceTouch,
  useDocumentListenerCleanup,
  webviewTerminal
} from './terminal-webview-document.test-fixture'

type OscLinkRange = { row: number; startCol: number; endCol: number; uri: string }

// Wait one macrotask so init()'s rAF chain (term.open -> ready) settles.
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 50))

/** An 80x24 grid holding one line of text at row 0. */
async function boot(
  line: string,
  {
    oscLinks,
    mouseTrackingMode = 'none',
    scrollbackRows = 0
  }: { oscLinks?: OscLinkRange[]; mouseTrackingMode?: string; scrollbackRows?: number } = {}
) {
  let currentLine = line
  const bridge = installTerminalWindow(() =>
    webviewTerminal({
      cols: 80,
      modes: { mouseTrackingMode },
      // A fixed-size element and grid, so the fit scale the tap coordinates assume never moves.
      element: { scrollWidth: 800, scrollHeight: 360 },
      open() {},
      resize() {},
      buffer: {
        active: {
          viewportY: 0,
          baseY: scrollbackRows,
          length: 1,
          cursorY: 0,
          type: 'normal',
          getLine: (row: number) =>
            row === 0
              ? {
                  // Honor the column range like real xterm, for cell to string-index conversion.
                  translateToString: (_trim?: boolean, start?: number, end?: number) =>
                    currentLine.slice(start ?? 0, end ?? currentLine.length),
                  getCell: () => ({ extended: undefined })
                }
              : null
        }
      }
    })
  )
  runBundledDocument()
  sendToDocument({ type: 'init', cols: 80, rows: 24, initialData: '', oscLinks })
  await settle()
  return {
    ...bridge,
    setLine: (nextLine: string) => {
      currentLine = nextLine
    }
  }
}

function drag(...points: [{ x: number; y: number }, ...{ x: number; y: number }[]]): void {
  const [start, ...moves] = points
  surfaceTouch('touchstart', [start])
  for (const move of moves) {
    surfaceTouch('touchmove', [move])
  }
  surfaceTouch('touchend', [])
}

const tap = (x: number, y: number) => drag({ x, y })

describe('terminal WebView tap routing', () => {
  // Fit scale here is min(1, innerWidth / (cellW*cols)) = 200 / 640 = 0.3125.
  const URL_LINE = 'visit https://example.com/foo now'
  const tapY = 2
  const screenXForCol = (col: number): number => col * 8 * 0.3125
  const tapX = screenXForCol(12)
  const openUrl = (url: string) => [{ type: 'open-url', url }]
  const FILE_TAP = {
    type: 'terminal-file-tap',
    pathText: '/tmp/result.json',
    line: 12,
    column: 3
  }
  const bootTui = () => boot('interactive prompt', { mouseTrackingMode: 'drag' })
  const bootScrollback = () => boot('plain output', { scrollbackRows: 50 })
  const proveLegacyEncoding = () => sendToDocument({ type: 'write', data: '\u001b[?1006l' })

  useDocumentListenerCleanup()
  beforeEach(() => {
    stubViewport(200, 400)
  })

  it('still posts open-url when the tap jitters a few pixels', async () => {
    // Why: movement under TAP_SLOP must not reclassify the tap as a scroll and drop the link.
    const bridge = await boot(URL_LINE)
    drag({ x: tapX, y: tapY }, { x: tapX + 11, y: tapY + 4 })
    expect(bridge.ofType('open-url')).toMatchObject(openUrl('https://example.com/foo'))
  })

  it('reports a touch tap to a mouse-tracking TUI without focusing native input', async () => {
    const bridge = await bootTui()
    proveLegacyEncoding()
    tap(20, tapY)
    expect(
      bridge
        .posted()
        .filter((message) => message.type === 'terminal-input' || message.type === 'terminal-tap')
        .map((message) => message.type)
    ).toEqual(['terminal-input'])
  })

  // The program may move its cursor to the tapped cell, so the app orders this report against the
  // live field's text instead of the wheel queue.
  it('marks the mouse report a touch tap sends as a click', async () => {
    const bridge = await bootTui()
    proveLegacyEncoding()
    tap(20, tapY)
    expect(bridge.ofType('terminal-input')).toEqual([expect.objectContaining({ click: true })])
  })

  it.each([
    {
      name: 'focuses native input without mouse bytes while the tracking encoding is unproven',
      start: bootTui
    },
    {
      name: 'reports a non-mouse touch tap without terminal mouse bytes',
      start: () => boot('plain prompt')
    }
  ])('$name', async ({ start }) => {
    const bridge = await start()
    tap(20, tapY)
    expect(bridge.ofType('terminal-input')).toEqual([])
    expect(bridge.ofType('terminal-tap')).toHaveLength(1)
  })

  it('opens the URL even right after a width-change reflow', async () => {
    const bridge = await boot(URL_LINE)
    sendToDocument({ type: 'reflow', cols: 100, rows: 24 })
    tap(tapX, tapY)
    expect(bridge.ofType('open-url')).toMatchObject(openUrl('https://example.com/foo'))
  })

  const issueLinks = [{ row: 0, startCol: 6, endCol: 11, uri: 'https://example.com/issue/1234' }]

  it('opens first-load OSC links from snapshot metadata on the exact cell range', async () => {
    const bridge = await boot('issue #1234 done', { oscLinks: issueLinks })
    tap(screenXForCol(7), tapY)
    expect(bridge.ofType('open-url')).toMatchObject(openUrl('https://example.com/issue/1234'))
  })

  it('opens first-load file OSC links through terminal file taps', async () => {
    const uri = 'file:///tmp/result.json#L12C3'
    const oscLinks = [{ row: 0, startCol: 5, endCol: 15, uri }]
    const bridge = await boot('open artifact here', { oscLinks })
    tap(screenXForCol(7), tapY)
    expect(bridge.ofType('open-url')).toEqual([])
    expect(bridge.ofType('terminal-file-tap')).toMatchObject([FILE_TAP])
  })

  it('opens plain file URLs through terminal file taps', async () => {
    const line = 'open file:///tmp/result.json#L12C3 now'
    const bridge = await boot(line)
    tap(screenXForCol(line.indexOf('result')), tapY)
    expect(bridge.ofType('terminal-file-tap')).toMatchObject([FILE_TAP])
  })

  it('does not open snapshot OSC links from adjacent terminal cells', async () => {
    const bridge = await boot('issue #1234 done', { oscLinks: issueLinks })
    tap(screenXForCol(12), tapY)
    expect(bridge.ofType('open-url')).toEqual([])
  })

  it('does not parse off-cell snapshot file OSC links while routing a tap', async () => {
    const oscLinks = Array.from({ length: 50 }, (_, index) => ({
      row: index + 1,
      startCol: 0,
      endCol: 10,
      uri: `file:///tmp/result-${index}.json#L1`
    }))
    const bridge = await boot('plain text', { oscLinks })

    const OriginalURL = window.URL
    let parseCount = 0
    const CountingURL = class extends OriginalURL {
      constructor(url: string | URL, base?: string | URL) {
        parseCount += 1
        super(url, base)
      }
    }
    Object.defineProperty(window, 'URL', { value: CountingURL, configurable: true })
    try {
      tap(screenXForCol(5), tapY)
    } finally {
      Object.defineProperty(window, 'URL', { value: OriginalURL, configurable: true })
    }

    expect(parseCount).toBe(0)
    expect(bridge.ofType('terminal-file-tap')).toEqual([])
  })

  it('does not open stale snapshot OSC links after the row text changes', async () => {
    const bridge = await boot('issue #1234 done', { oscLinks: issueLinks })
    bridge.setLine('issue plain done')
    tap(screenXForCol(7), tapY)
    expect(bridge.ofType('open-url')).toEqual([])
  })

  it('does not post open-url for a scroll gesture past the tap slop', async () => {
    const bridge = await boot(URL_LINE)
    drag({ x: tapX, y: tapY }, { x: tapX, y: tapY + 120 })
    expect(bridge.ofType('open-url')).toEqual([])
  })

  // Why: 15px rows at this fit scale are ~4.7px on screen, so these drags scroll rows while
  // staying inside TAP_SLOP.
  it('does not tap after a short drag that scrolled scrollback', async () => {
    const bridge = await bootScrollback()
    drag({ x: 20, y: 100 }, { x: 20, y: 88 })
    expect(bridge.ofType('terminal-tap')).toEqual([])
  })

  it('does not tap or click after a short drag that scrolled a mouse-tracking TUI', async () => {
    const bridge = await bootTui()
    proveLegacyEncoding()
    drag({ x: 20, y: 100 }, { x: 20, y: 88 })
    expect(bridge.ofType('terminal-tap')).toEqual([])
    // Wheel reports only: no button-press (space) or release (#) report.
    const reports = bridge.inputBytes().split('\u001b[M').slice(1)
    expect(reports.length).toBeGreaterThan(0)
    expect(reports.every((report) => report[0] === '`' || report[0] === 'a')).toBe(true)
  })

  it.each([
    { name: 'still taps when the touch moves less than a row', moves: [97] },
    {
      name: 'still taps when the touch moves a row and back before anything scrolls',
      moves: [94, 100]
    }
  ])('$name', async ({ moves }) => {
    const bridge = await bootScrollback()
    drag({ x: 20, y: 100 }, ...moves.map((y) => ({ x: 20, y })))
    expect(bridge.ofType('terminal-tap')).toHaveLength(1)
  })

  it('does not tap when the touch stops a coast', async () => {
    let now = 1_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const bridge = await bootScrollback()
    surfaceTouch('touchstart', [{ x: 20, y: 300 }])
    now += 16
    surfaceTouch('touchmove', [{ x: 20, y: 240 }])
    now += 16
    surfaceTouch('touchmove', [{ x: 20, y: 180 }])
    surfaceTouch('touchend', [])
    const beforeStoppingTouch = bridge.posted().length

    tap(20, 180)

    const after = bridge.posted().slice(beforeStoppingTouch)
    expect(after.filter((message) => message.type === 'terminal-tap')).toEqual([])
  })
})
