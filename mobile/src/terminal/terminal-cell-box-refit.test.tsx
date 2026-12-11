import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalWebViewHandle } from './terminal-webview-contract'
import { useTerminalViewportRefit } from './terminal-viewport-refit'
import { TerminalViewportMeasurements } from './terminal-viewport-measurements'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  Platform: { OS: 'android' },
  useWindowDimensions: () => ({ width: 427, height: 900 })
}))

const HANDLE = 'term-1'

/** The session's refit over one open terminal whose document reported a `cellWidth` box. */
function refitHarness(cellWidth: number, measuredHandle = HANDLE) {
  const terminal: TerminalWebViewHandle = {
    prepareForForegroundRecovery: vi.fn(),
    write: vi.fn(),
    init: vi.fn(),
    resize: vi.fn(),
    reflow: vi.fn(),
    clear: vi.fn(),
    // The reported box, 47 rows high in the 710 px frame.
    fitDimensions: vi.fn((frame: { width: number }) => ({
      cols: Math.floor(frame.width / cellWidth),
      rows: 47
    })),
    resetZoom: vi.fn(),
    cancelSelect: vi.fn(),
    doSelectAll: vi.fn(),
    awaitReady: vi.fn(async () => {})
  }
  const viewportMeasurements = new TerminalViewportMeasurements()
  viewportMeasurements.recordFrame(measuredHandle, { width: 427, height: 710 })
  viewportMeasurements.record(measuredHandle, { cols: 55, rows: 47 })
  const subscribeToTerminal = vi.fn()
  const unsubscribeTerminal = vi.fn()
  let refit: ReturnType<typeof useTerminalViewportRefit> | undefined
  function Probe() {
    refit = useTerminalViewportRefit({
      activeHandleRef: { current: HANDLE },
      visibleTerminalHandlesRef: {
        current: measuredHandle === HANDLE ? [HANDLE] : [HANDLE, measuredHandle]
      },
      terminalRefs: { current: new Map([[measuredHandle, terminal]]) },
      viewportMeasurements,
      nativeChatCoveredRef: { current: false },
      clientRef: { current: null },
      deviceTokenRef: { current: null },
      connState: 'connected',
      tabStripVisible: false,
      textScale: 1,
      unsubscribeTerminal,
      subscribeToTerminal
    })
    return null
  }
  act(() => {
    renderer = create(createElement(Probe))
  })
  return {
    terminal,
    viewportMeasurements,
    subscribeToTerminal,
    report: (handle: string) => act(() => refit!.notifyTerminalCellBoxChange(handle)),
    // Phone layout records the pane's geometry before it notifies the refit.
    layOut: (width: number) =>
      act(() => {
        viewportMeasurements.recordFrame(HANDLE, { width, height: 710 })
        refit!.notifyTerminalFrameWidth()
      })
  }
}

let renderer: ReactTestRenderer | undefined
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.useRealTimers()
})

describe('a new cell box for the open terminal', () => {
  it('refits the PTY to the grid the new box fits, as after a renderer swap', async () => {
    const harness = refitHarness(7.8)
    harness.report(HANDLE)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(harness.terminal.fitDimensions).toHaveBeenLastCalledWith({ width: 427, height: 710 })
    expect(harness.viewportMeasurements.fresh(HANDLE)).toEqual({ cols: 54, rows: 47 })
    expect(harness.subscribeToTerminal).toHaveBeenCalledWith(HANDLE)
  })

  it('leaves a terminal that is not on screen alone', async () => {
    const harness = refitHarness(7.8)
    harness.report('term-2')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(harness.subscribeToTerminal).not.toHaveBeenCalled()
    expect(harness.viewportMeasurements.fresh(HANDLE)).toEqual({ cols: 55, rows: 47 })
  })

  it('refits a visible companion at its measured grid without focusing it', async () => {
    const harness = refitHarness(7.8, 'term-2')
    harness.report('term-2')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(harness.viewportMeasurements.fresh('term-2')).toEqual({ cols: 54, rows: 47 })
    expect(harness.subscribeToTerminal).toHaveBeenCalledExactlyOnceWith('term-2')
  })

  it('leaves the PTY alone when a new frame width holds the same grid, as sub-pixel jitter does', async () => {
    const harness = refitHarness(23 / 3)
    harness.layOut(427.3)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(harness.subscribeToTerminal).not.toHaveBeenCalled()
    expect(harness.viewportMeasurements.fresh(HANDLE)).toEqual({ cols: 55, rows: 47 })
  })

  it('refits when a new frame width holds a different grid', async () => {
    const harness = refitHarness(23 / 3)
    harness.layOut(420)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(harness.terminal.fitDimensions).toHaveBeenLastCalledWith({ width: 420, height: 710 })
    expect(harness.viewportMeasurements.fresh(HANDLE)).toEqual({ cols: 54, rows: 47 })
  })
})
