import type * as ReactModule from 'react'
import type * as StoreModule from '@/store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PASTE_TERMINAL_TEXT_EVENT, SYNC_FIT_PANES_EVENT } from '@/constants/terminal'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { schedulePaneRevealRepaint } from '@/lib/pane-manager/pane-reveal-repaint'
import { useAppStore } from '@/store'
import { useTerminalPaneGlobalEffects } from './use-terminal-pane-global-effects'
import { TERMINAL_PASTE_DIRECT_MAX_BYTES } from './terminal-paste-limits'
import {
  cleanupGlobalEffectsTestWindow,
  createLivePaneManagerRegistry,
  installGlobalEffectsTestWindow
} from './use-terminal-pane-global-effects-test-harness'

const mocks = vi.hoisted(() => ({
  captureScrollState: vi.fn(),
  fitAndFocusPanes: vi.fn(),
  fitPanes: vi.fn(),
  focusActivePane: vi.fn(),
  flushTerminalOutput: vi.fn(),
  getTerminalOutputEpoch: vi.fn(() => 0),
  handleTerminalFileDrop: vi.fn(),
  enforceTerminalCurrentScrollIntent: vi.fn(),
  syncTerminalScrollIntentFromViewport: vi.fn(),
  pasteTerminalText: vi.fn(),
  recordTerminalUserInputForLeaf: vi.fn(),
  requestTerminalBacklogRecovery: vi.fn(),
  restoreScrollState: vi.fn(),
  restoreScrollStateAfterLayout: vi.fn()
}))

const reactRefState = vi.hoisted(() => ({
  slots: [] as { current: unknown }[],
  index: 0,
  effectDeps: [] as (readonly unknown[] | undefined)[],
  effectIndex: 0
}))

function beginHookRender(): void {
  reactRefState.index = 0
  reactRefState.effectIndex = 0
}

function resetHookRefs(): void {
  reactRefState.slots = []
  reactRefState.effectDeps = []
  beginHookRender()
}

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof ReactModule>()
  return {
    ...actual,
    useCallback: <T extends (...args: never[]) => unknown>(callback: T) => callback,
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      const index = reactRefState.effectIndex++
      const previous = reactRefState.effectDeps[index]
      reactRefState.effectDeps[index] = deps
      if (!deps || !previous || deps.some((value, i) => !Object.is(value, previous[i]))) {
        effect()
      }
    },
    useRef: <T>(value: T) => {
      const index = reactRefState.index
      reactRefState.index += 1
      if (!reactRefState.slots[index]) {
        reactRefState.slots[index] = { current: value }
      }
      return reactRefState.slots[index] as { current: T }
    }
  }
})

vi.mock('./pane-helpers', () => ({
  fitAndFocusPanes: mocks.fitAndFocusPanes,
  fitPanes: mocks.fitPanes,
  focusActivePane: mocks.focusActivePane
}))

vi.mock('@/lib/pane-manager/pane-terminal-output-scheduler', () => ({
  flushTerminalOutput: mocks.flushTerminalOutput,
  requestTerminalBacklogRecovery: mocks.requestTerminalBacklogRecovery
}))

vi.mock('@/lib/pane-manager/pane-scroll', () => ({
  captureScrollState: mocks.captureScrollState,
  getTerminalOutputEpoch: mocks.getTerminalOutputEpoch,
  restoreScrollState: mocks.restoreScrollState,
  restoreScrollStateAfterLayout: mocks.restoreScrollStateAfterLayout
}))

vi.mock('@/lib/pane-manager/terminal-scroll-intent', () => ({
  enforceTerminalCurrentScrollIntent: mocks.enforceTerminalCurrentScrollIntent,
  syncTerminalScrollIntentFromViewport: mocks.syncTerminalScrollIntentFromViewport
}))

vi.mock('./terminal-drop-handler', () => ({
  handleTerminalFileDrop: mocks.handleTerminalFileDrop
}))

vi.mock('./terminal-bracketed-paste', () => ({
  BRACKETED_PASTE_END: '\u001b[201~',
  BRACKETED_PASTE_START: '\u001b[200~',
  pasteTerminalText: mocks.pasteTerminalText,
  sanitizeTerminalPasteText: (text: string) => text.split('\u001b').join('\u241b')
}))

vi.mock('./terminal-input-activity', () => ({
  recordTerminalUserInputForLeaf: mocks.recordTerminalUserInputForLeaf
}))

// Why: this suite invokes the hook outside a real React render (the react mock
// above runs effects synchronously and manages refs by hand), so a reactive
// useAppStore(selector) call would throw an "Invalid hook call". Read the
// current snapshot synchronously instead; getState/setState stay real so tests
// can seed terminalLayoutsByTabId.
vi.mock('@/store', async (importOriginal) => {
  const actual = await importOriginal<typeof StoreModule>()
  const realHook = actual.useAppStore
  const testHook = ((selector?: (state: ReturnType<typeof realHook.getState>) => unknown) =>
    selector ? selector(realHook.getState()) : realHook.getState()) as typeof realHook
  Object.assign(testHook, realHook)
  return { ...actual, useAppStore: testHook }
})

type Pane = { id: number; terminal: object; [key: string]: unknown }

function createManager(panes: Pane[] = [], activePane: Pane | null = null) {
  return {
    getPanes: vi.fn(() => panes),
    getActivePane: vi.fn(() => activePane),
    setActivePane: vi.fn(),
    resumeRendering: vi.fn(),
    suspendRendering: vi.fn(),
    resetWebglTextureAtlases: vi.fn(),
    refreshAllPanes: vi.fn(),
    scheduleRevealRepaint: vi.fn(),
    scheduleRevealPresent: vi.fn(),
    fitAllPanes: vi.fn(),
    fitAllRevealedPanes: vi.fn()
  }
}

type FakeManager = ReturnType<typeof createManager>
type EffectsArgs = Parameters<typeof useTerminalPaneGlobalEffects>[0]

/** Mounts the hook as the active visible tab; `rerender` keeps the same refs across renders. */
function useMountedEffects(manager: FakeManager, overrides: Partial<EffectsArgs> = {}) {
  let args: EffectsArgs = {
    tabId: 'tab-1',
    isActive: true,
    isVisible: true,
    isSyncFitEnabled: true,
    paneCount: 1,
    managerRef: { current: manager as never },
    terminalManager: manager as never,
    containerRef: { current: null },
    paneTransportsRef: { current: new Map() },
    isActiveRef: { current: false },
    isVisibleRef: { current: false },
    toggleExpandPane: vi.fn(),
    ...overrides
  }
  const useRerender = (next: Partial<EffectsArgs> = {}): void => {
    args = { ...args, ...next }
    beginHookRender()
    useTerminalPaneGlobalEffects(args)
  }
  useRerender()
  return { args, rerender: useRerender }
}

const HIDDEN_TAB = { isActive: false, isVisible: false }
const VISIBLE_TAB = { isActive: true, isVisible: true }

function windowListener(eventName: string) {
  return vi.mocked(window.addEventListener).mock.calls.find(([name]) => name === eventName)?.[1]
}

function requireListener(
  listener: EventListenerOrEventListenerObject | undefined,
  eventName: string
): EventListener {
  if (typeof listener !== 'function') {
    throw new Error(`expected ${eventName} listener`)
  }
  return listener
}

function stubImmediateAnimationFrame(): void {
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((callback: FrameRequestCallback) => {
      callback(0)
      return 1
    })
  )
}

async function flushPasteTasks(iterations = 3): Promise<void> {
  for (let index = 0; index < iterations; index++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

describe('useTerminalPaneGlobalEffects', () => {
  const { registerManagerForReset, unregisterAllManagers } = createLivePaneManagerRegistry()
  const terminal = { name: 'terminal-a' }
  const singlePane = { id: 1, terminal }

  beforeEach(() => {
    resetHookRefs()
    vi.clearAllMocks()
    installGlobalEffectsTestWindow()
  })

  afterEach(() => {
    unregisterAllManagers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    cleanupGlobalEffectsTestWindow()
  })

  describe('active PTY reporting', () => {
    function seedActiveLeafPty(ptyId: string): void {
      useAppStore.setState({
        terminalLayoutsByTabId: {
          'tab-1': {
            root: null,
            activeLeafId: 'leaf-1',
            expandedLeafId: null,
            ptyIdsByLeafId: { 'leaf-1': ptyId }
          }
        }
      })
    }

    it('reports the active local PTY to the main output scheduler', () => {
      seedActiveLeafPty('pty-active')

      useMountedEffects(createManager([singlePane], singlePane))

      expect(window.api.pty.setActiveRendererPty).toHaveBeenCalledWith('pty-active', true)
    })

    it('re-reports the active PTY when the active leaf rebinds to a new PTY without visibility changing', () => {
      seedActiveLeafPty('pty-old')
      const { rerender } = useMountedEffects(createManager([singlePane], singlePane), {
        isWorktreeActive: true
      })
      expect(window.api.pty.setActiveRendererPty).toHaveBeenCalledWith('pty-old', true)

      // Deferred reattach rebinds the active leaf to a new PTY; isActive/isVisible/
      // isWorktreeActive never flip, so only the reactive leaf→PTY binding changes.
      seedActiveLeafPty('pty-new')
      rerender()

      expect(window.api.pty.setActiveRendererPty).toHaveBeenCalledWith('pty-new', true)
    })

    it('does not report a backgrounded tab active even when its active leaf has a live PTY', () => {
      seedActiveLeafPty('pty-active')

      useMountedEffects(createManager([singlePane], singlePane), {
        ...HIDDEN_TAB,
        isWorktreeActive: false,
        isSyncFitEnabled: false
      })

      expect(window.api.pty.setActiveRendererPty).not.toHaveBeenCalled()
    })
  })

  describe('programmatic paste events', () => {
    function usePasteTarget() {
      const pasteTarget = {
        name: 'terminal-a',
        focus: vi.fn(),
        modes: { bracketedPasteMode: false }
      }
      const pane = { id: 1, leafId: 'leaf-1', terminal: pasteTarget }
      const transport = {
        getPtyId: vi.fn(() => 'pty-1'),
        isConnected: vi.fn(() => true),
        sendInput: vi.fn<(data: string) => boolean>(() => true)
      }
      useMountedEffects(createManager([pane], pane), {
        paneTransportsRef: { current: new Map([[pane.id, transport]]) as never }
      })
      const paste = async (text: string, iterations?: number): Promise<void> => {
        requireListener(
          windowListener(PASTE_TERMINAL_TEXT_EVENT),
          PASTE_TERMINAL_TEXT_EVENT
        )(new CustomEvent(PASTE_TERMINAL_TEXT_EVENT, { detail: { tabId: 'tab-1', text } }))
        await flushPasteTasks(iterations)
      }
      return { terminal: pasteTarget, transport, paste }
    }

    it('records terminal input for targeted paste events', async () => {
      const { terminal, paste } = usePasteTarget()

      await paste('git status')

      expect(mocks.pasteTerminalText).toHaveBeenCalledWith(terminal, 'git status', {
        forceBracketedPaste: false
      })
      expect(mocks.recordTerminalUserInputForLeaf).toHaveBeenCalledWith('tab-1', 'leaf-1')
      expect(terminal.focus).toHaveBeenCalledOnce()
    })

    it('chunks large programmatic paste events through the pane PTY transport', async () => {
      const largePaste = `${'x'.repeat(TERMINAL_PASTE_DIRECT_MAX_BYTES)}tail`

      const { terminal, transport, paste } = usePasteTarget()

      await paste(largePaste, 12)

      expect(mocks.pasteTerminalText).not.toHaveBeenCalled()
      expect(transport.sendInput.mock.calls.map((call) => call[0]).join('')).toBe(largePaste)
      expect(transport.sendInput.mock.calls.length).toBeGreaterThan(1)
      expect(mocks.recordTerminalUserInputForLeaf).toHaveBeenCalledWith('tab-1', 'leaf-1')
      expect(terminal.focus).toHaveBeenCalledOnce()
    })
  })

  describe('sync-fit registration', () => {
    const useHiddenStartupMount = (manager: FakeManager, isSyncFitEnabled: boolean) =>
      useMountedEffects(manager, { ...HIDDEN_TAB, isSyncFitEnabled, paneCount: 0 })

    it('skips global sync-fit registration for hidden non-measurable terminal panes', () => {
      useHiddenStartupMount(createManager(), false)

      expect(windowListener(SYNC_FIT_PANES_EVENT)).toBeUndefined()
    })

    it('registers global sync-fit for measurable hidden startup panes', () => {
      const manager = createManager()

      useHiddenStartupMount(manager, true)

      requireListener(
        windowListener(SYNC_FIT_PANES_EVENT),
        SYNC_FIT_PANES_EVENT
      )(new Event(SYNC_FIT_PANES_EVENT))
      expect(manager.fitAllPanes).toHaveBeenCalledTimes(1)
    })
  })

  describe('window and document recovery', () => {
    function useRecoveryMount(manager: FakeManager, overrides: Partial<EffectsArgs> = {}) {
      registerManagerForReset(manager)
      useMountedEffects(manager, overrides)
    }

    const mockDocumentListeners = () =>
      vi.fn<(name: string, listener: EventListenerOrEventListenerObject) => void>()

    function stubDocument(
      visibilityState: () => DocumentVisibilityState,
      addEventListener: ReturnType<typeof mockDocumentListeners>
    ): void {
      vi.stubGlobal('document', {
        get visibilityState() {
          return visibilityState()
        },
        addEventListener,
        removeEventListener: vi.fn()
      })
    }

    it('keeps the shared glyph atlas warm on plain window refocus', () => {
      const manager = createManager()

      // Why: deliberate reversal of the #6354 focus-clear. A refocus atlas wipe
      // forces every pane to re-rasterize at once, and xterm's page-merge
      // clear-model flag is consumed by a single renderer (#4480), so panes that
      // lose the race paint garbled glyphs while an agent streams. Focus must
      // stay a WebGL-retry + pane-scoped repaint boundary only.
      useRecoveryMount(manager, { paneCount: 0 })
      const onFocus = requireListener(windowListener('focus'), 'focus')
      vi.clearAllMocks()
      onFocus(new Event('focus'))
      onFocus(new Event('focus'))
      onFocus(new Event('focus'))

      // Count proof: repeated refocus performs zero shared-atlas wipes. It routes
      // to the atlas-preserving present (scheduleRevealPresent), never the
      // atlas-clearing reveal repaint, which would clear each pane's shared atlas.
      expect(manager.resetWebglTextureAtlases).not.toHaveBeenCalled()
      expect(manager.scheduleRevealRepaint).not.toHaveBeenCalled()
      expect(manager.scheduleRevealPresent).toHaveBeenCalledTimes(3)
    })

    it('recovers visible terminal rendering and input when the window regains focus', () => {
      const manager = createManager([singlePane], singlePane)

      useRecoveryMount(manager)
      const onFocus = requireListener(windowListener('focus'), 'focus')
      // Clear the mount-time reveal spies so the assertions measure only the
      // focus event, not the initial visibility resume.
      vi.clearAllMocks()
      onFocus(new Event('focus'))

      expect(mocks.requestTerminalBacklogRecovery).toHaveBeenCalledWith(terminal)
      expect(mocks.flushTerminalOutput).toHaveBeenCalledWith(terminal, { maxChars: 64 * 1024 })
      expect(manager.resumeRendering).toHaveBeenCalledTimes(1)
      // Refocus recovery uses the same wobble-resistant reveal fit path.
      expect(manager.fitAllRevealedPanes).toHaveBeenCalledTimes(1)
      expect(mocks.focusActivePane).toHaveBeenCalledWith(manager)
      expect(mocks.fitAndFocusPanes).not.toHaveBeenCalled()
      // Why: refocus recovery is atlas-preserving — no shared-atlas reset, no
      // registry-wide repaint, and no atlas-clearing reveal repaint; the
      // atlas-preserving present covers stale pixels.
      expect(manager.resetWebglTextureAtlases).not.toHaveBeenCalled()
      expect(manager.refreshAllPanes).not.toHaveBeenCalled()
      expect(manager.scheduleRevealRepaint).not.toHaveBeenCalled()
      expect(manager.scheduleRevealPresent).toHaveBeenCalledTimes(1)
    })

    it('clears WebGL texture atlases when the OS resumes', () => {
      const manager = createManager()
      const captured: { onSystemResumed: (() => void) | null } = { onSystemResumed: null }
      ;(
        window.api.ui as unknown as { onSystemResumed: (callback: () => void) => () => void }
      ).onSystemResumed = vi.fn((callback: () => void) => {
        captured.onSystemResumed = callback
        return vi.fn()
      })

      useRecoveryMount(manager, { paneCount: 0 })

      expect(captured.onSystemResumed).toBeTypeOf('function')
      vi.clearAllMocks()
      captured.onSystemResumed?.()

      // Why: OS resume is a genuine wake — GPU state may be stale without a
      // context-loss event, so the shared-atlas clear and full repaint still run.
      expect(manager.resetWebglTextureAtlases).toHaveBeenCalledTimes(1)
      expect(manager.refreshAllPanes).toHaveBeenCalledTimes(1)
    })

    it('preserves WebGL texture atlases when the active terminal document becomes visible', () => {
      let visibilityState: DocumentVisibilityState = 'hidden'
      const addEventListener = mockDocumentListeners()
      stubDocument(() => visibilityState, addEventListener)
      const manager = createManager()
      const siblingManager = { resetWebglTextureAtlases: vi.fn() }

      registerManagerForReset(siblingManager)
      useRecoveryMount(manager, { paneCount: 0 })

      const onVisibilityChange = requireListener(
        addEventListener.mock.calls.find(([name]) => name === 'visibilitychange')?.[1],
        'visibilitychange'
      )
      vi.clearAllMocks()
      onVisibilityChange(new Event('visibilitychange'))
      expect(manager.resetWebglTextureAtlases).not.toHaveBeenCalled()
      expect(siblingManager.resetWebglTextureAtlases).not.toHaveBeenCalled()

      visibilityState = 'visible'
      onVisibilityChange(new Event('visibilitychange'))

      expect(manager.resetWebglTextureAtlases).not.toHaveBeenCalled()
      expect(siblingManager.resetWebglTextureAtlases).not.toHaveBeenCalled()
      expect(manager.scheduleRevealPresent).toHaveBeenCalledTimes(1)
    })

    it('registers document visibility recovery for visible inactive terminals but not hidden ones', () => {
      const addEventListener = mockDocumentListeners()
      stubDocument(() => 'visible', addEventListener)
      const manager = createManager()
      const useFreshMount = (isActive: boolean, isVisible: boolean): boolean => {
        resetHookRefs()
        addEventListener.mockClear()
        useMountedEffects(manager, {
          isActive,
          isVisible,
          isSyncFitEnabled: isVisible,
          paneCount: 0
        })
        return addEventListener.mock.calls.some(([eventName]) => eventName === 'visibilitychange')
      }

      expect(useFreshMount(false, true)).toBe(true)
      expect(useFreshMount(true, false)).toBe(false)
    })
  })

  describe('visibility resume', () => {
    function useRevealMount(manager: FakeManager, overrides: Partial<EffectsArgs> = {}) {
      registerManagerForReset(manager)
      return useMountedEffects(manager, { isWorktreeActive: true, ...overrides })
    }

    function expectLightResume(manager: FakeManager): void {
      expect(mocks.requestTerminalBacklogRecovery).toHaveBeenCalledWith(terminal)
      expect(mocks.flushTerminalOutput).not.toHaveBeenCalled()
      expect(manager.resumeRendering).not.toHaveBeenCalled()
      expect(mocks.fitAndFocusPanes).not.toHaveBeenCalled()
      expect(mocks.fitPanes).not.toHaveBeenCalled()
      expect(manager.resetWebglTextureAtlases).not.toHaveBeenCalled()
      expect(manager.refreshAllPanes).not.toHaveBeenCalled()
      expect(manager.scheduleRevealRepaint).not.toHaveBeenCalled()
      expect(manager.scheduleRevealPresent).toHaveBeenCalledTimes(1)
      expect(mocks.focusActivePane).toHaveBeenCalledWith(manager)
    }

    it('flushes visible terminal panes before resuming rendering and fitting', () => {
      vi.useFakeTimers()
      vi.stubGlobal('requestAnimationFrame', undefined)
      const order: string[] = []
      const terminalA = { name: 'terminal-a' }
      const terminalB = { name: 'terminal-b' }
      const getPanes = vi.fn(() => [
        { id: 1, terminal: terminalA },
        { id: 2, terminal: terminalB }
      ])
      const manager = createManager()
      manager.getPanes = getPanes
      manager.resumeRendering.mockImplementation(() => order.push('resume'))
      manager.resetWebglTextureAtlases.mockImplementation(() => order.push('reset-atlas'))
      manager.scheduleRevealRepaint.mockImplementation(() => {
        order.push('reveal-repaint')
        schedulePaneRevealRepaint(getPanes as never)
      })
      manager.scheduleRevealPresent.mockImplementation(() => order.push('reveal-present'))
      manager.refreshAllPanes.mockImplementation(() => order.push('refresh'))
      manager.fitAllRevealedPanes.mockImplementation(() => order.push('fit-reveal'))
      mocks.flushTerminalOutput.mockImplementation((terminal: { name: string }) => {
        order.push(`flush:${terminal.name}`)
      })
      mocks.requestTerminalBacklogRecovery.mockImplementation((terminal: { name: string }) => {
        order.push(`recover:${terminal.name}`)
      })
      mocks.captureScrollState.mockImplementation((terminal: { name: string }) => {
        order.push(`capture:${terminal.name}`)
        return { terminalName: terminal.name }
      })
      mocks.restoreScrollStateAfterLayout.mockImplementation((terminal: { name: string }) => {
        order.push(`restore:${terminal.name}`)
      })
      mocks.enforceTerminalCurrentScrollIntent.mockImplementation((terminal: { name: string }) => {
        order.push(`intent:${terminal.name}`)
      })
      mocks.fitAndFocusPanes.mockImplementation(() => order.push('fit-focus'))

      // Why: the settled reveal resets atlases through the live-manager registry.
      registerManagerForReset(manager)
      const { args } = useMountedEffects(manager, { paneCount: 2 })

      expect(order).toEqual([
        'capture:terminal-a',
        'capture:terminal-b',
        'recover:terminal-a',
        'flush:terminal-a',
        'recover:terminal-b',
        'flush:terminal-b',
        'resume',
        'fit-reveal',
        'intent:terminal-a',
        'intent:terminal-b',
        'reveal-present'
      ])
      vi.advanceTimersByTime(0)
      // A healthy shared atlas is not cleared on an ordinary worktree reveal.
      expect(manager.resetWebglTextureAtlases).not.toHaveBeenCalled()
      expect(manager.scheduleRevealRepaint).not.toHaveBeenCalled()
      expect(mocks.restoreScrollStateAfterLayout).not.toHaveBeenCalled()
      expect(mocks.flushTerminalOutput).toHaveBeenNthCalledWith(1, terminalA, {
        maxChars: 256 * 1024
      })
      expect(mocks.flushTerminalOutput).toHaveBeenNthCalledWith(2, terminalB, {
        maxChars: 256 * 1024
      })
      expect(mocks.fitPanes).not.toHaveBeenCalled()
      expect(args.isActiveRef.current).toBe(true)
      expect(args.isVisibleRef.current).toBe(true)
    })

    it('uses a light resume for tab switches while the worktree stays active', () => {
      vi.useFakeTimers()
      stubImmediateAnimationFrame()
      const manager = createManager([singlePane])
      const { rerender } = useRevealMount(manager)

      vi.clearAllMocks()
      rerender(HIDDEN_TAB)
      expect(manager.suspendRendering).not.toHaveBeenCalled()
      rerender(VISIBLE_TAB)

      expectLightResume(manager)
      vi.advanceTimersByTime(500)
    })

    it.each([
      ['skips focus while the chat leaf is active', true],
      ['keeps focusing an active split terminal leaf', false]
    ])('chat view mode %s', (_label, covered) => {
      stubImmediateAnimationFrame()
      const pane = {
        id: 1,
        terminal,
        container: { querySelector: vi.fn(() => (covered ? {} : null)) }
      }
      const manager = createManager([pane], pane)

      useRevealMount(manager, { isChatViewMode: true })

      expect(pane.container.querySelector).toHaveBeenCalledWith('.native-chat-pane-shell')
      expect(mocks.focusActivePane.mock.calls).toEqual(covered ? [] : [[manager]])
    })

    it('keeps visible active-state updates on the light resume path', () => {
      vi.useFakeTimers()
      stubImmediateAnimationFrame()
      const manager = createManager([singlePane])
      const { rerender } = useRevealMount(manager, { isActive: false })

      vi.clearAllMocks()
      rerender({ isActive: true })

      expectLightResume(manager)
      vi.advanceTimersByTime(500)
    })

    it('suspends rendering when delayed hydration mounts a hidden terminal', () => {
      const manager = createManager([singlePane])
      const managerRef: { current: PaneManager | null } = { current: null }
      const { rerender } = useRevealMount(manager, {
        ...HIDDEN_TAB,
        managerRef,
        terminalManager: null
      })
      expect(manager.suspendRendering).not.toHaveBeenCalled()

      managerRef.current = manager as never
      rerender({ terminalManager: manager as never })
      expect(manager.suspendRendering).toHaveBeenCalledTimes(1)

      vi.clearAllMocks()
      rerender(VISIBLE_TAB)

      expect(mocks.requestTerminalBacklogRecovery).toHaveBeenCalledWith(terminal)
      expect(mocks.flushTerminalOutput).toHaveBeenCalledWith(terminal, { maxChars: 256 * 1024 })
      expect(manager.resumeRendering).toHaveBeenCalledTimes(1)
    })

    it('suspends a tab-hidden terminal when its worktree surface becomes hidden', () => {
      const manager = createManager([singlePane])
      const { rerender } = useRevealMount(manager)

      vi.clearAllMocks()
      rerender(HIDDEN_TAB)
      expect(manager.suspendRendering).not.toHaveBeenCalled()
      rerender({ isWorktreeActive: false })
      expect(manager.suspendRendering).toHaveBeenCalledTimes(1)
      expect(manager.fitAllPanes).not.toHaveBeenCalled()

      vi.clearAllMocks()
      rerender({ ...VISIBLE_TAB, isWorktreeActive: true })

      expect(mocks.requestTerminalBacklogRecovery).toHaveBeenCalledWith(terminal)
      expect(mocks.flushTerminalOutput).toHaveBeenCalledWith(terminal, { maxChars: 256 * 1024 })
      expect(manager.resumeRendering).toHaveBeenCalledTimes(1)
      // Reveal must route through fitAllRevealedPanes, never the sync fitAllPanes.
      expect(manager.fitAllRevealedPanes).toHaveBeenCalledTimes(1)
      expect(manager.fitAllPanes).not.toHaveBeenCalled()
      expect(mocks.focusActivePane).toHaveBeenCalledWith(manager)
      expect(mocks.fitAndFocusPanes).not.toHaveBeenCalled()
      expect(manager.resetWebglTextureAtlases).not.toHaveBeenCalled()
      expect(manager.refreshAllPanes).not.toHaveBeenCalled()
      expect(manager.scheduleRevealRepaint).not.toHaveBeenCalled()
      expect(manager.scheduleRevealPresent).toHaveBeenCalled()
    })

    it('enforces scroll intent after hidden layout changes the viewport', () => {
      const manager = createManager([singlePane])
      let nextCapturedState = { marker: 'initial' }
      mocks.captureScrollState.mockImplementation(() => nextCapturedState)
      const { rerender } = useMountedEffects(manager)

      nextCapturedState = { marker: 'before-hide' }
      rerender(HIDDEN_TAB)
      nextCapturedState = { marker: 'hidden-corrupted' }
      rerender(VISIBLE_TAB)

      expect(mocks.captureScrollState).toHaveBeenCalledTimes(2)
      expect(manager.suspendRendering).toHaveBeenCalledTimes(1)
      expect(mocks.restoreScrollStateAfterLayout).not.toHaveBeenCalled()
      expect(mocks.enforceTerminalCurrentScrollIntent).toHaveBeenLastCalledWith(terminal)
    })
  })
})
