import { createElement, createRef } from 'react'
import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { TerminalWebView } from './TerminalWebView'
import type { TerminalWebViewHandle } from './terminal-webview-contract'
import { nativeWebViewMethods, nativeWebViewOf } from './terminal-webview-native-view.test-fixture'

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Platform: { OS: 'android' }
  })
)

vi.mock('react-native-webview', async () =>
  (await import('./terminal-webview-native-view.test-fixture')).nativeWebViewModule()
)

const FRAME = { width: 427, height: 710 }
const scale = 1
const cellAt = (fontScale: number, cellWidth = 23 / 3) => ({ fontScale, cellWidth, cellHeight: 15 })
const cellBoxNotify = (cellWidth: number, refit: boolean) => ({
  type: 'cell-box',
  cellBox: cellAt(scale, cellWidth),
  refit
})

beforeEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

function mount(textScale = scale) {
  const ref = createRef<TerminalWebViewHandle>()
  const onCellBoxChange = vi.fn()
  const renderer = mountTree(createElement(TerminalWebView, { ref, textScale, onCellBoxChange }))
  const view = nativeWebViewOf(renderer)
  const handle = () => {
    if (!ref.current) {
      throw new Error('no handle')
    }
    return ref.current
  }
  const loadStart = () => act(() => view.node().props.onLoadStart())
  return { ...view, renderer, handle, loadStart, onCellBoxChange }
}

describe('the cell box xterm laid out', () => {
  it('sizes a fit from web-ready, which the document sends once its terminal is built', () => {
    const { handle, notify, postedTypes } = mount()
    expect(handle().fitDimensions(FRAME)).toBeNull()
    notify({ type: 'web-ready', cellBox: cellAt(scale) })
    expect(handle().fitDimensions(FRAME)).toEqual({ cols: 55, rows: 47 })
    expect(postedTypes()).not.toContain('measure')
  })

  it('fits each box the document reports, and refits only when the document says so', () => {
    // The document holds the grid and decides; its tests pin the one-refit bound.
    const { handle, notify, onCellBoxChange } = mount()
    notify({ type: 'web-ready', cellBox: cellAt(scale) })
    notify(cellBoxNotify(7.9, false))
    expect(onCellBoxChange).not.toHaveBeenCalled()
    expect(handle().fitDimensions(FRAME)).toEqual({ cols: 54, rows: 47 })
    notify(cellBoxNotify(7.8, true))
    expect(onCellBoxChange).toHaveBeenCalledTimes(1)
    expect(handle().fitDimensions(FRAME)).toEqual({ cols: 54, rows: 47 })
  })

  it('fits from the box the current document reported, not one an earlier document did', () => {
    const { handle, notify, loadStart } = mount()
    notify({ type: 'web-ready', cellBox: cellAt(scale) })
    loadStart()
    notify({ type: 'web-ready', cellBox: null })
    expect(handle().fitDimensions(FRAME)).toBeNull()
  })

  it("fits only from a ready box at the app's text scale", () => {
    const { handle, notify, loadStart } = mount(1.5)
    // A document built at mount keeps that scale; a reload after a text-size change reports it.
    notify({ type: 'web-ready', cellBox: cellAt(1) })
    expect(handle().fitDimensions(FRAME)).toBeNull()
    loadStart()
    notify({ type: 'web-ready', cellBox: cellAt(1.5) })
    expect(handle().fitDimensions(FRAME)).toEqual({ cols: 55, rows: 47 })
  })

  it('fits in the app from the reported box, and sends the frame with every grid', () => {
    const { handle, notify, posted, postedTypes } = mount()
    notify({ type: 'web-ready', cellBox: cellAt(scale) })
    expect(handle().fitDimensions({ width: 427.5, height: 0 })).toBeNull()
    expect(handle().fitDimensions({ width: 427.5, height: 710 })).toEqual({ cols: 55, rows: 47 })
    const frame = { width: 427.5, height: 710 }
    handle().init({ cols: 55, rows: 47, initialData: '', frame })
    handle().resize(55, 47, frame)
    handle().reflow(55, 47, frame)
    const grids = posted().filter((message) =>
      ['init', 'resize', 'reflow'].includes(String(message.type))
    )
    expect(grids.map((message) => message.frame)).toEqual([frame, frame, frame])
    expect(postedTypes()).not.toContain('measure')
  })

  it('sends nothing before a ready: a load start drops what was queued', () => {
    const { handle, notify, loadStart, postedTypes } = mount()
    handle().init({ cols: 55, rows: 47, initialData: 'snapshot', frame: null })
    expect(postedTypes()).toEqual([])
    loadStart()
    notify({ type: 'web-ready', cellBox: cellAt(scale) })
    expect(postedTypes()).not.toContain('init')
  })

  it('reloads the same view when its content process ends', () => {
    const { node } = mount()
    const view = node()
    act(() => view.props.onContentProcessDidTerminate({ nativeEvent: {} }))
    expect(nativeWebViewMethods.reload).toHaveBeenCalledTimes(1)
    expect(node()).toBe(view)
  })

  it('drops queued and coalesced commands on a reload or a lost content process', () => {
    vi.useFakeTimers()
    const { handle, notify, loadStart, node, postedTypes } = mount()
    loadStart()
    handle().write('for the reloaded document')
    loadStart()
    handle().write('for the lost content process')
    act(() => node().props.onContentProcessDidTerminate({ nativeEvent: {} }))
    notify({ type: 'web-ready', cellBox: cellAt(scale) })
    act(() => {
      vi.runAllTimers()
    })
    expect(postedTypes()).not.toContain('write')
    handle().write('for the current document')
    act(() => {
      vi.runAllTimers()
    })
    expect(postedTypes()).toContain('write')
  })

  it('tells the document the app text scale before it builds its terminal', () => {
    const { node } = mount(1.25)
    const html: string = node().props.source.html
    const start = html.indexOf('window.__quirkyTerminalTextScale = 1.25;')
    expect(start).toBeGreaterThan(-1)
    // Ahead of the document script, in the page itself, so no platform can run it late.
    expect(start).toBeLessThan(html.indexOf('startTerminalDocument'))
  })

  it('keeps the source it mounted with across renders, so a new text scale does not reload', () => {
    const { node, renderer } = mount(1)
    const source = node().props.source
    act(() => renderer.update(createElement(TerminalWebView, { textScale: 1.5 })))
    expect(node().props.source).toBe(source)
  })

  it('tells a document whose view was hidden at mount not to build before ready', () => {
    const renderer = mountTree(createElement(TerminalWebView, { shownAtMount: false }))
    expect(nativeWebViewOf(renderer).node().props.source.html).toContain(
      'window.__quirkyTerminalShown = false;'
    )
  })
})
