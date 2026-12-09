import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { registerTerminalDockControllerBridge } from './fork-terminal-dock/terminal-dock-controller-bridge'
import {
  recoverVisibleTerminalWindowWake,
  resumeTerminalVisibility
} from './terminal-visibility-resume'

vi.mock('@/lib/pane-manager/pane-manager-registry', () => ({
  resetAndRefreshAllTerminalWebglAtlases: vi.fn()
}))
const presentPaneViewport = vi.fn()
const presentPaneViewportPreservingSynchronizedOutput = vi.fn()
vi.mock('@/lib/pane-manager/pane-webgl-renderer', () => ({
  presentPaneViewport: (pane: unknown) => presentPaneViewport(pane),
  presentPaneViewportPreservingSynchronizedOutput: (pane: unknown) =>
    presentPaneViewportPreservingSynchronizedOutput(pane)
}))
vi.mock('@/lib/pane-manager/pane-terminal-output-scheduler', () => ({
  flushTerminalOutput: vi.fn(),
  requestTerminalBacklogRecovery: vi.fn()
}))
vi.mock('@/lib/pane-manager/terminal-scroll-intent', () => ({
  enforceTerminalCurrentScrollIntent: vi.fn(),
  syncTerminalScrollIntentFromViewport: vi.fn()
}))
vi.mock('./pane-helpers', () => ({
  fitAndFocusPanes: vi.fn(),
  fitPanes: vi.fn(),
  focusActivePane: vi.fn()
}))
const flushDeferredPaneMetricOptionsIfMeasurable = vi.fn((_pane: unknown) => false)
vi.mock('@/lib/pane-manager/pane-fit', () => ({
  flushDeferredPaneMetricOptionsIfMeasurable: (pane: unknown) =>
    flushDeferredPaneMetricOptionsIfMeasurable(pane)
}))
const repairPaneWebglCanvasDprMismatch = vi.fn((_pane: unknown) => false)
vi.mock('@/lib/pane-manager/terminal-canvas-dpr-repair', () => ({
  repairPaneWebglCanvasDprMismatch: (pane: unknown) => repairPaneWebglCanvasDprMismatch(pane)
}))
const resetTerminalLinkifierHoverState = vi.fn()
const isTerminalLinkifierHoverActive = vi.fn((_terminal: unknown) => false)
vi.mock('@/lib/pane-manager/terminal-linkifier-hover-reset', () => ({
  resetTerminalLinkifierHoverState: (terminal: unknown) =>
    resetTerminalLinkifierHoverState(terminal),
  isTerminalLinkifierHoverActive: (terminal: unknown) => isTerminalLinkifierHoverActive(terminal)
}))

const paneDockOwnsFocus = vi.fn(() => false)
// Ownership now comes from the dock's module bridge rather than an argument, so the
// callers thread only the tab id and a registered dock is what makes one appear.
const focusOwnership = { tabId: 'tab-1' }
let unregisterDockBridge: (() => void) | null = null

beforeEach(() => {
  unregisterDockBridge = registerTerminalDockControllerBridge('tab-1', {
    paneDockOwnsFocus,
    notePanePtyBindingChanged: vi.fn(),
    undockOnConfirmedAgentExit: vi.fn(),
    prunePassthroughForRetiredPane: vi.fn()
  })
})

afterEach(() => {
  unregisterDockBridge?.()
  unregisterDockBridge = null
})

/** Asserts the call threaded this tab's dock ownership, whose lookup routes to the bridge. */
function expectThreadedOwnership(ownership: unknown): void {
  const threaded = ownership as { tabId: string; paneDockOwnsFocus: (key: string) => boolean }
  expect(threaded.tabId).toBe('tab-1')
  paneDockOwnsFocus.mockClear()
  threaded.paneDockOwnsFocus('tab-1:leaf-1')
  expect(paneDockOwnsFocus).toHaveBeenCalledWith('tab-1:leaf-1')
}

type FakeManager = {
  getPanes: ReturnType<typeof vi.fn>
  resumeRendering: ReturnType<typeof vi.fn>
  scheduleRevealRepaint: ReturnType<typeof vi.fn>
  scheduleRevealPresent: ReturnType<typeof vi.fn>
  fitAllPanes: ReturnType<typeof vi.fn>
  fitAllRevealedPanes: ReturnType<typeof vi.fn>
}

function createManager(order: string[] = []): FakeManager {
  return {
    getPanes: vi.fn(() => []),
    resumeRendering: vi.fn(() => order.push('resume-rendering')),
    scheduleRevealRepaint: vi.fn(() => order.push('reveal-repaint')),
    scheduleRevealPresent: vi.fn(() => order.push('reveal-present')),
    // Stubbed to assert reveals route through fitAllRevealedPanes, never fitAllPanes.
    fitAllPanes: vi.fn(() => order.push('fit-sync')),
    fitAllRevealedPanes: vi.fn(() => order.push('fit-reveal'))
  }
}

function resumeArgs(manager: FakeManager, shouldUseLightTabResume: boolean) {
  return {
    ...focusOwnership,
    manager: manager as never as PaneManager,
    isActive: true,
    isChatViewMode: false,
    wasVisible: false,
    shouldUseLightTabResume,
    captureViewportPositions: vi.fn(() => new Map()),
    withSuppressedScrollTracking: (callback: () => void) => callback()
  }
}

describe('resumeTerminalVisibility reveal repaint', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    repairPaneWebglCanvasDprMismatch.mockReturnValue(false)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('schedules an atlas-preserving present on a light tab reveal', () => {
    // The light path is the "click the tab that was not open" gesture: it has
    // no rendering resume or fit, so without this repaint a hidden-while-
    // working pane keeps compositing pre-hide pixels.
    const manager = createManager()
    resumeTerminalVisibility(resumeArgs(manager, true))

    expect(manager.scheduleRevealRepaint).not.toHaveBeenCalled()
    expect(manager.scheduleRevealPresent).toHaveBeenCalledTimes(1)
    expect(manager.resumeRendering).not.toHaveBeenCalled()
  })

  it('threads dock focus ownership through light and heavy resume refocus', async () => {
    const { focusActivePane } = vi.mocked(await import('./pane-helpers'))
    const manager = createManager()

    resumeTerminalVisibility(resumeArgs(manager, true))
    resumeTerminalVisibility(resumeArgs(manager, false))

    expect(focusActivePane).toHaveBeenNthCalledWith(1, manager, expect.anything())
    expect(focusActivePane).toHaveBeenNthCalledWith(2, manager, expect.anything())
    expectThreadedOwnership(vi.mocked(focusActivePane).mock.calls[0]?.[1])
    expectThreadedOwnership(vi.mocked(focusActivePane).mock.calls[1]?.[1])
  })

  it('captures native trim movement before enforcing viewport intent', async () => {
    const terminal = { name: 'trimmed-terminal' }
    const manager = createManager()
    manager.getPanes.mockReturnValue([{ terminal }])
    const { enforceTerminalCurrentScrollIntent, syncTerminalScrollIntentFromViewport } = vi.mocked(
      await import('@/lib/pane-manager/terminal-scroll-intent')
    )

    resumeTerminalVisibility(resumeArgs(manager, true))

    expect(syncTerminalScrollIntentFromViewport).toHaveBeenCalledWith(terminal)
    expect(syncTerminalScrollIntentFromViewport.mock.invocationCallOrder[0]).toBeLessThan(
      enforceTerminalCurrentScrollIntent.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
    )
  })

  it('resets each pane linkifier hover cache on reveal so links recover without a scroll', () => {
    const first = { name: 'pane-a' }
    const second = { name: 'pane-b' }
    const manager = createManager()
    manager.getPanes.mockReturnValue([{ terminal: first }, { terminal: second }])

    resumeTerminalVisibility(resumeArgs(manager, false))

    expect(resetTerminalLinkifierHoverState).toHaveBeenCalledWith(first)
    expect(resetTerminalLinkifierHoverState).toHaveBeenCalledWith(second)
  })

  it('schedules the settled present after rendering resumes on a heavy reveal', () => {
    const order: string[] = []
    const manager = createManager(order)
    resumeTerminalVisibility(resumeArgs(manager, false))

    expect(order).toEqual(['resume-rendering', 'fit-reveal', 'reveal-present'])
  })

  it('routes a heavy reveal through fitAllRevealedPanes, not the sync fit', () => {
    // Regression: the sync reveal fit applied a transient one-column DOM↔WebGL grid, garbling grok on restore.
    const manager = createManager()
    resumeTerminalVisibility(resumeArgs(manager, false))

    expect(manager.fitAllRevealedPanes).toHaveBeenCalledTimes(1)
    expect(manager.fitAllPanes).not.toHaveBeenCalled()
  })

  it('leaves heavy metric flushing to the reveal fit after rendering resumes', () => {
    const manager = createManager()
    manager.getPanes.mockReturnValue([{ terminal: {} }])

    resumeTerminalVisibility(resumeArgs(manager, false))

    expect(manager.resumeRendering).toHaveBeenCalledTimes(1)
    expect(manager.fitAllRevealedPanes).toHaveBeenCalledTimes(1)
    expect(flushDeferredPaneMetricOptionsIfMeasurable).not.toHaveBeenCalled()
  })

  it('rebuilds the atlas synchronously when a heavy reveal repaired a dpr mismatch', async () => {
    // A repaired backing store leaves the shared atlas holding glyphs rasterized
    // at the old dpr. Waiting two frames for the settled rebuild would paint
    // those wrong-size glyphs first, so this path stays synchronous.
    const pane = { terminal: {} }
    const manager = createManager()
    manager.getPanes.mockReturnValue([pane])
    repairPaneWebglCanvasDprMismatch.mockReturnValueOnce(true)
    const { resetAndRefreshAllTerminalWebglAtlases } = vi.mocked(
      await import('@/lib/pane-manager/pane-manager-registry')
    )

    resumeTerminalVisibility(resumeArgs(manager, false))

    expect(repairPaneWebglCanvasDprMismatch).toHaveBeenCalledWith(pane)
    expect(resetAndRefreshAllTerminalWebglAtlases).toHaveBeenCalledTimes(1)
    expect(resetAndRefreshAllTerminalWebglAtlases).toHaveBeenCalledWith('visibility-resume-dpr')
    expect(presentPaneViewportPreservingSynchronizedOutput).not.toHaveBeenCalled()
    expect(manager.scheduleRevealRepaint).toHaveBeenCalledTimes(1)
  })

  it('presents immediately on a heavy reveal so no pre-hide pixels survive the settle', async () => {
    // Without this present the canvas composites pre-hide pixels until the
    // settled rebuild lands two frames later, which under load is not two frames.
    const pane = { terminal: {} }
    const manager = createManager()
    manager.getPanes.mockReturnValue([pane])
    const { resetAndRefreshAllTerminalWebglAtlases } = vi.mocked(
      await import('@/lib/pane-manager/pane-manager-registry')
    )

    resumeTerminalVisibility(resumeArgs(manager, false))

    expect(presentPaneViewportPreservingSynchronizedOutput).toHaveBeenCalledWith(pane)
    // A healthy shared atlas is never cleared on an ordinary reveal.
    expect(resetAndRefreshAllTerminalWebglAtlases).not.toHaveBeenCalled()
    expect(manager.scheduleRevealRepaint).not.toHaveBeenCalled()
  })

  it('does not fit on a light tab reveal', () => {
    const manager = createManager()
    resumeTerminalVisibility(resumeArgs(manager, true))

    expect(manager.fitAllRevealedPanes).not.toHaveBeenCalled()
    expect(manager.fitAllPanes).not.toHaveBeenCalled()
  })

  it.each([
    ['light', true],
    ['heavy', false]
  ])('does not focus the covered terminal on a %s chat reveal', async (_path, lightResume) => {
    const manager = createManager()
    const args = resumeArgs(manager, lightResume)
    args.isChatViewMode = true
    const { focusActivePane } = vi.mocked(await import('./pane-helpers'))

    resumeTerminalVisibility(args)

    expect(focusActivePane).not.toHaveBeenCalled()
  })

  it.each([
    ['light', true],
    ['heavy', false]
  ])('keeps focusing an active terminal on a %s reveal', async (_path, lightResume) => {
    const manager = createManager()
    const { focusActivePane } = vi.mocked(await import('./pane-helpers'))

    resumeTerminalVisibility(resumeArgs(manager, lightResume))

    // Why: this fork always threads dock focus ownership as the second argument,
    // so the upstream case is asserted on the manager plus that ownership record.
    expect(focusActivePane).toHaveBeenCalledWith(manager, expect.anything())
    expectThreadedOwnership(vi.mocked(focusActivePane).mock.calls.at(-1)?.[1])
  })

  it('checks each pane for a stale WebGL backing on a light tab reveal', () => {
    const first = { terminal: { name: 'pane-a' } }
    const second = { terminal: { name: 'pane-b' } }
    const manager = createManager()
    manager.getPanes.mockReturnValue([first, second])

    resumeTerminalVisibility(resumeArgs(manager, true))

    expect(repairPaneWebglCanvasDprMismatch).toHaveBeenCalledTimes(2)
    expect(repairPaneWebglCanvasDprMismatch).toHaveBeenNthCalledWith(1, first)
    expect(repairPaneWebglCanvasDprMismatch).toHaveBeenNthCalledWith(2, second)
  })

  it('flushes hidden-era metric options on reveal and refits the light path', () => {
    // A font change while hidden must land and refit on reveal, or cols/rows
    // stay pinned to the old metrics.
    const manager = createManager()
    manager.getPanes.mockReturnValue([{ terminal: {} }])
    flushDeferredPaneMetricOptionsIfMeasurable.mockReturnValueOnce(true)

    resumeTerminalVisibility(resumeArgs(manager, true))

    expect(flushDeferredPaneMetricOptionsIfMeasurable).toHaveBeenCalledTimes(1)
    expect(manager.fitAllRevealedPanes).toHaveBeenCalledTimes(1)
  })

  it('fits window wake recovery through the stable path, not the sync fit', () => {
    const manager = createManager()
    recoverVisibleTerminalWindowWake({
      ...focusOwnership,
      manager: manager as never as PaneManager,
      isActive: true,
      isChatViewMode: false,
      clearGlyphAtlases: false
    })

    expect(manager.fitAllRevealedPanes).toHaveBeenCalledTimes(1)
    expect(manager.fitAllPanes).not.toHaveBeenCalled()
  })

  it('threads dock focus ownership through window-wake refocus', async () => {
    const { focusActivePane } = vi.mocked(await import('./pane-helpers'))
    const manager = createManager()

    recoverVisibleTerminalWindowWake({
      ...focusOwnership,
      manager: manager as never as PaneManager,
      isActive: true,
      isChatViewMode: false,
      clearGlyphAtlases: false
    })

    expect(focusActivePane).toHaveBeenCalledWith(manager, expect.anything())
    expectThreadedOwnership(vi.mocked(focusActivePane).mock.calls.at(-1)?.[1])
  })

  it('does not focus the covered terminal during chat window-wake recovery', async () => {
    const manager = createManager()
    const { focusActivePane } = vi.mocked(await import('./pane-helpers'))

    recoverVisibleTerminalWindowWake({
      ...focusOwnership,
      manager: manager as never as PaneManager,
      isActive: true,
      isChatViewMode: true,
      clearGlyphAtlases: false
    })

    expect(focusActivePane).not.toHaveBeenCalled()
  })

  it('repairs WebGL canvas backing-store dpr on window wake', () => {
    // Clamshell undock: dpr changes while the pane stayed "visible" with a
    // stale backing store; tab-reveal is not in the path.
    const first = { terminal: { name: 'pane-a' } }
    const second = { terminal: { name: 'pane-b' } }
    const manager = createManager()
    manager.getPanes.mockReturnValue([first, second])
    repairPaneWebglCanvasDprMismatch.mockReturnValueOnce(true)

    recoverVisibleTerminalWindowWake({
      ...focusOwnership,
      manager: manager as never as PaneManager,
      isActive: true,
      isChatViewMode: false,
      clearGlyphAtlases: false
    })

    expect(repairPaneWebglCanvasDprMismatch).toHaveBeenCalledTimes(2)
    expect(repairPaneWebglCanvasDprMismatch).toHaveBeenNthCalledWith(1, first)
    expect(repairPaneWebglCanvasDprMismatch).toHaveBeenNthCalledWith(2, second)
    expect(presentPaneViewport).toHaveBeenCalledWith(first)
  })

  it('latches viewport intent before refocus recovery flushes streaming output', async () => {
    const terminal = { name: 'streaming-terminal' }
    const manager = createManager()
    manager.getPanes.mockReturnValue([{ terminal }])
    const { syncTerminalScrollIntentFromViewport } = vi.mocked(
      await import('@/lib/pane-manager/terminal-scroll-intent')
    )
    const { flushTerminalOutput } = vi.mocked(
      await import('@/lib/pane-manager/pane-terminal-output-scheduler')
    )

    recoverVisibleTerminalWindowWake({
      ...focusOwnership,
      manager: manager as never as PaneManager,
      isActive: true,
      isChatViewMode: false,
      clearGlyphAtlases: false
    })

    expect(flushTerminalOutput).toHaveBeenCalledOnce()
    expect(syncTerminalScrollIntentFromViewport).toHaveBeenCalledOnce()
    expect(syncTerminalScrollIntentFromViewport.mock.invocationCallOrder[0]).toBeLessThan(
      flushTerminalOutput.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
    )
  })

  it('does not overwrite pre-reveal intent after queuing hidden output', async () => {
    const terminal = { name: 'hidden-streaming-terminal' }
    const manager = createManager()
    manager.getPanes.mockReturnValue([{ terminal }])
    const { syncTerminalScrollIntentFromViewport } = vi.mocked(
      await import('@/lib/pane-manager/terminal-scroll-intent')
    )
    const { flushTerminalOutput } = vi.mocked(
      await import('@/lib/pane-manager/pane-terminal-output-scheduler')
    )

    resumeTerminalVisibility(resumeArgs(manager, false))

    expect(flushTerminalOutput).toHaveBeenCalledOnce()
    expect(syncTerminalScrollIntentFromViewport).toHaveBeenCalledOnce()
    expect(syncTerminalScrollIntentFromViewport.mock.invocationCallOrder[0]).toBeLessThan(
      flushTerminalOutput.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
    )
  })

  it('resets each pane linkifier hover cache on window wake recovery so links recover without a scroll', () => {
    const first = { name: 'pane-a' }
    const second = { name: 'pane-b' }
    const manager = createManager()
    manager.getPanes.mockReturnValue([{ terminal: first }, { terminal: second }])

    recoverVisibleTerminalWindowWake({
      ...focusOwnership,
      manager: manager as never as PaneManager,
      isActive: true,
      isChatViewMode: false,
      clearGlyphAtlases: false
    })

    expect(resetTerminalLinkifierHoverState).toHaveBeenCalledWith(first)
    expect(resetTerminalLinkifierHoverState).toHaveBeenCalledWith(second)
  })

  it('keeps a genuinely-hovered link intact on window wake recovery', () => {
    const hovered = { name: 'hovered-pane' }
    const manager = createManager()
    manager.getPanes.mockReturnValue([{ terminal: hovered }])
    isTerminalLinkifierHoverActive.mockReturnValueOnce(true)

    recoverVisibleTerminalWindowWake({
      ...focusOwnership,
      manager: manager as never as PaneManager,
      isActive: true,
      isChatViewMode: false,
      clearGlyphAtlases: false
    })

    expect(resetTerminalLinkifierHoverState).not.toHaveBeenCalled()
  })

  it('schedules the atlas-clearing repaint on genuine wake recovery', () => {
    const manager = createManager()
    recoverVisibleTerminalWindowWake({
      ...focusOwnership,
      manager: manager as never as PaneManager,
      isActive: false,
      isChatViewMode: false,
      clearGlyphAtlases: true
    })

    expect(manager.scheduleRevealRepaint).toHaveBeenCalledTimes(1)
    expect(manager.scheduleRevealPresent).not.toHaveBeenCalled()
  })

  it('clears shared glyph atlases only on genuine wake recovery', async () => {
    const { resetAndRefreshAllTerminalWebglAtlases } = vi.mocked(
      await import('@/lib/pane-manager/pane-manager-registry')
    )
    const manager = createManager()
    recoverVisibleTerminalWindowWake({
      ...focusOwnership,
      manager: manager as never as PaneManager,
      isActive: false,
      isChatViewMode: false,
      clearGlyphAtlases: true
    })

    expect(resetAndRefreshAllTerminalWebglAtlases).toHaveBeenCalledTimes(1)
  })

  it('keeps the warm glyph atlas on plain-refocus recovery', async () => {
    // Deliberate reversal of the #6354 focus-clear: wiping the shared atlas on
    // every refocus forces a mass re-rasterization that can hit xterm's atlas
    // page-merge race (#4480) and garble streaming panes. Focus recovery must
    // resume rendering and present WITHOUT the atlas-clearing reveal repaint —
    // scheduleRevealRepaint runs shared-atlas recovery, so the refocus path
    // must route to the atlas-preserving present instead.
    const { resetAndRefreshAllTerminalWebglAtlases } = vi.mocked(
      await import('@/lib/pane-manager/pane-manager-registry')
    )
    const manager = createManager()
    recoverVisibleTerminalWindowWake({
      ...focusOwnership,
      manager: manager as never as PaneManager,
      isActive: false,
      isChatViewMode: false,
      clearGlyphAtlases: false
    })

    expect(resetAndRefreshAllTerminalWebglAtlases).not.toHaveBeenCalled()
    expect(manager.resumeRendering).toHaveBeenCalledTimes(1)
    expect(manager.scheduleRevealPresent).toHaveBeenCalledTimes(1)
    expect(manager.scheduleRevealRepaint).not.toHaveBeenCalled()
  })
})
