import { beforeEach, describe, expect, it, vi } from 'vitest'

const { screenGetCursorScreenPointMock } = vi.hoisted(() => ({
  screenGetCursorScreenPointMock: vi.fn(() => ({ x: 0, y: 0 }))
}))

vi.mock('electron', () => ({
  screen: { getCursorScreenPoint: screenGetCursorScreenPointMock }
}))

import { setupGuestContextMenu } from './browser-guest-context-menu'
import {
  noteInjectedRightPress,
  requirePresentedGuestContextMenu,
  watchInjectedGuestContextMenus
} from './browser-guest-context-menu-target'
import { runWithActiveRpcCaller } from '../runtime/rpc/rpc-active-caller'

describe('setupGuestContextMenu', () => {
  const browserTabId = 'tab-1'
  let rendererSendMock: ReturnType<typeof vi.fn>
  let guestOnMock: ReturnType<typeof vi.fn>
  let guestOffMock: ReturnType<typeof vi.fn>

  function makeGuest(overrides: Record<string, unknown> = {}) {
    return {
      getURL: vi.fn(() => 'https://example.com'),
      canGoBack: vi.fn(() => true),
      canGoForward: vi.fn(() => false),
      navigationHistory: {
        canGoBack: vi.fn(() => true),
        canGoForward: vi.fn(() => false)
      },
      isDestroyed: () => false,
      on: guestOnMock,
      off: guestOffMock,
      ...overrides
    } as unknown as Electron.WebContents
  }

  function makeRenderer() {
    return { send: rendererSendMock } as unknown as Electron.WebContents
  }

  beforeEach(() => {
    rendererSendMock = vi.fn()
    guestOnMock = vi.fn()
    guestOffMock = vi.fn()
    screenGetCursorScreenPointMock.mockReturnValue({ x: 0, y: 0 })
  })

  function triggerContextMenu(
    _guest: Electron.WebContents,
    params: Partial<Electron.ContextMenuParams>
  ) {
    type Listener = (event: object, params: Electron.ContextMenuParams) => void
    const handlers: Listener[] = guestOnMock.mock.calls
      .filter((call) => call[0] === 'context-menu')
      .map((call) => call[1])
    // SAFETY: fixtures supply the Electron fields consumed by these listeners.
    const typed = {
      x: 0,
      y: 0,
      linkURL: '',
      menuSourceType: 'mouse',
      ...params
    } as Electron.ContextMenuParams
    for (const handler of handlers) {
      handler({}, typed)
    }
  }

  it('passes through guest viewport coordinates (params.x/y) to the renderer', () => {
    const guest = makeGuest()
    const renderer = makeRenderer()

    setupGuestContextMenu({
      browserTabId,
      guest,
      resolveRenderer: () => renderer
    })

    triggerContextMenu(guest, { x: 150, y: 275 })

    expect(rendererSendMock).toHaveBeenCalledWith(
      'browser:context-menu-requested',
      expect.objectContaining({ x: 150, y: 275 })
    )
  })

  it('includes navigation state and page URL alongside coordinates', () => {
    screenGetCursorScreenPointMock.mockReturnValue({ x: 500, y: 375 })
    const guest = makeGuest({
      getURL: vi.fn(() => 'https://test.dev/page'),
      navigationHistory: {
        canGoBack: vi.fn(() => true),
        canGoForward: vi.fn(() => true)
      }
    })
    const renderer = makeRenderer()

    setupGuestContextMenu({
      browserTabId,
      guest,
      resolveRenderer: () => renderer
    })

    triggerContextMenu(guest, { x: 50, y: 75, linkURL: 'https://test.dev/link' })

    expect(rendererSendMock).toHaveBeenCalledWith('browser:context-menu-requested', {
      browserPageId: browserTabId,
      x: 50,
      y: 75,
      screenX: 500,
      screenY: 375,
      pageUrl: 'https://test.dev/page',
      linkUrl: 'https://test.dev/link',
      selectionText: '',
      canGoBack: true,
      canGoForward: true,
      editable: null,
      image: null
    })
  })

  it('forwards the native selection text so the renderer can offer Copy', () => {
    const guest = makeGuest()
    const renderer = makeRenderer()

    setupGuestContextMenu({
      browserTabId,
      guest,
      resolveRenderer: () => renderer
    })

    triggerContextMenu(guest, { x: 10, y: 20, selectionText: 'copied selection' })

    expect(rendererSendMock).toHaveBeenCalledWith(
      'browser:context-menu-requested',
      expect.objectContaining({ selectionText: 'copied selection' })
    )
  })

  it('routes a genuine viewer menu away from desktop chrome and does not reuse its press', () => {
    const guest = makeGuest()
    setupGuestContextMenu({ browserTabId, guest, resolveRenderer: makeRenderer })
    const deliver = vi.fn()
    const stop = watchInjectedGuestContextMenus(guest, deliver)
    const viewer = { kind: 'paired-device', deviceId: 'viewer-a' } as const
    const press = { subscriptionId: 'stream-a', requestId: 'press-a' }
    runWithActiveRpcCaller(viewer, () => noteInjectedRightPress(guest, press))
    triggerContextMenu(guest, { selectionText: 'selected by the viewer' })

    expect(rendererSendMock).not.toHaveBeenCalled()
    expect(deliver).toHaveBeenCalledExactlyOnceWith(
      press,
      expect.objectContaining({ selectionText: 'selected by the viewer' }),
      'viewer-a'
    )
    const presented = runWithActiveRpcCaller(viewer, () =>
      requirePresentedGuestContextMenu(guest, 'press-a')
    )
    expect(presented.target.selectionText).toBe('selected by the viewer')
    expect(() =>
      runWithActiveRpcCaller({ kind: 'paired-device', deviceId: 'viewer-b' }, () =>
        requirePresentedGuestContextMenu(guest, 'press-a')
      )
    ).toThrow()
    triggerContextMenu(guest, { selectionText: 'selected locally' })

    expect(rendererSendMock).toHaveBeenCalledWith(
      'browser:context-menu-requested',
      expect.objectContaining({ selectionText: 'selected locally' })
    )
    expect(deliver).toHaveBeenCalledTimes(1)
    stop()
  })

  it('invalidates a nested menu when an ancestor reloads, but not on a sibling navigation', () => {
    const guest = makeGuest()
    const frame = (id: number, parent: Electron.WebFrameMain | null): Electron.WebFrameMain => {
      // SAFETY: the menu watcher uses only frame identity, URL, parent and liveness.
      return {
        frameTreeNodeId: id,
        parent,
        url: 'https://example.com/frame',
        detached: false,
        isDestroyed: () => false
      } as Electron.WebFrameMain
    }
    const outer = frame(1, null)
    const inner = frame(2, outer)
    const sibling = frame(3, null)
    const deliver = vi.fn()
    const stop = watchInjectedGuestContextMenus(guest, deliver)
    const viewer = { kind: 'paired-device', deviceId: 'viewer-a' } as const
    runWithActiveRpcCaller(viewer, () =>
      noteInjectedRightPress(guest, { subscriptionId: 'stream-a', requestId: 'nested' })
    )
    triggerContextMenu(guest, { frame: inner, linkURL: 'https://example.com/nested' })
    const readMenu = () =>
      runWithActiveRpcCaller(viewer, () => requirePresentedGuestContextMenu(guest, 'nested'))
    const navigate = guestOnMock.mock.calls.find(([event]) => event === 'did-start-navigation')?.[1]
    expect(readMenu().frame).toBe(inner)
    navigate({ isMainFrame: false, frame: sibling })
    expect(readMenu().target.linkUrl).toBe('https://example.com/nested')
    navigate({ isMainFrame: false, frame: outer })
    expect(() => readMenu()).toThrow('This page menu is no longer open.')
    stop()
  })

  it('reads navigation state from navigationHistory', () => {
    const deprecatedCanGoBack = vi.fn(() => false)
    const deprecatedCanGoForward = vi.fn(() => false)
    const guest = makeGuest({
      canGoBack: deprecatedCanGoBack,
      canGoForward: deprecatedCanGoForward,
      navigationHistory: {
        canGoBack: vi.fn(() => true),
        canGoForward: vi.fn(() => true)
      }
    })
    const renderer = makeRenderer()

    setupGuestContextMenu({
      browserTabId,
      guest,
      resolveRenderer: () => renderer
    })

    triggerContextMenu(guest, { x: 50, y: 75 })

    expect(deprecatedCanGoBack).not.toHaveBeenCalled()
    expect(deprecatedCanGoForward).not.toHaveBeenCalled()
    expect(rendererSendMock).toHaveBeenCalledWith(
      'browser:context-menu-requested',
      expect.objectContaining({ canGoBack: true, canGoForward: true })
    )
  })

  it('describes the editable field and image under the cursor', () => {
    const renderer = makeRenderer()
    setupGuestContextMenu({ browserTabId, guest: makeGuest(), resolveRenderer: () => renderer })

    triggerContextMenu(makeGuest(), {
      isEditable: true,
      editFlags: {
        canUndo: true,
        canRedo: false,
        canCut: true,
        canCopy: true,
        canPaste: false,
        canSelectAll: true,
        canDelete: true,
        canEditRichly: false
      },
      misspelledWord: 'quikc',
      dictionarySuggestions: ['quick', 'quirk', 'quack', 'quiche', 'quince', 'quinoa'],
      mediaType: 'image',
      srcURL: 'https://cdn.test/a.png',
      hasImageContents: true
    })

    expect(rendererSendMock).toHaveBeenCalledWith(
      'browser:context-menu-requested',
      expect.objectContaining({
        editable: {
          canUndo: true,
          canRedo: false,
          canCut: true,
          canCopy: true,
          canPaste: false,
          canSelectAll: true,
          spelling: {
            suggestions: ['quick', 'quirk', 'quack', 'quiche', 'quince'],
            misspelledWord: 'quikc'
          }
        },
        image: { url: 'https://cdn.test/a.png', canCopy: true }
      })
    )
  })

  it('does not send when renderer is unavailable', () => {
    const guest = makeGuest()

    setupGuestContextMenu({
      browserTabId,
      guest,
      resolveRenderer: () => null
    })

    triggerContextMenu(guest, { x: 100, y: 200 })

    expect(rendererSendMock).not.toHaveBeenCalled()
  })

  it('cleans up context-menu listener on teardown', () => {
    const guest = makeGuest()

    const cleanup = setupGuestContextMenu({
      browserTabId,
      guest,
      resolveRenderer: () => makeRenderer()
    })

    cleanup()

    expect(guestOffMock).toHaveBeenCalledWith('context-menu', expect.any(Function))
  })

  describe('dismiss handler', () => {
    function triggerMouseEvent(button: string, type: string = 'mouseDown') {
      const beforeMouseHandler = guestOnMock.mock.calls.find(
        (call) => call[0] === 'before-mouse-event'
      )?.[1] as ((event: unknown, mouse: { type: string; button: string }) => void) | undefined

      expect(beforeMouseHandler).toBeTypeOf('function')
      beforeMouseHandler!({}, { type, button })
    }

    it('dismisses context menu on left-click', () => {
      const guest = makeGuest()
      const renderer = makeRenderer()

      setupGuestContextMenu({
        browserTabId,
        guest,
        resolveRenderer: () => renderer
      })

      triggerContextMenu(guest, { x: 100, y: 200 })
      rendererSendMock.mockClear()

      triggerMouseEvent('left')

      expect(rendererSendMock).toHaveBeenCalledWith('browser:context-menu-dismissed', {
        browserPageId: browserTabId
      })
    })

    it('does not dismiss context menu on right-click', () => {
      const guest = makeGuest()
      const renderer = makeRenderer()

      setupGuestContextMenu({
        browserTabId,
        guest,
        resolveRenderer: () => renderer
      })

      triggerContextMenu(guest, { x: 100, y: 200 })
      rendererSendMock.mockClear()

      triggerMouseEvent('right')

      expect(rendererSendMock).not.toHaveBeenCalledWith(
        'browser:context-menu-dismissed',
        expect.anything()
      )
    })

    it('dismisses context menu on middle-click', () => {
      const guest = makeGuest()
      const renderer = makeRenderer()

      setupGuestContextMenu({
        browserTabId,
        guest,
        resolveRenderer: () => renderer
      })

      triggerContextMenu(guest, { x: 100, y: 200 })
      rendererSendMock.mockClear()

      triggerMouseEvent('middle')

      expect(rendererSendMock).toHaveBeenCalledWith('browser:context-menu-dismissed', {
        browserPageId: browserTabId
      })
    })

    it('ignores non-mouseDown events', () => {
      const guest = makeGuest()
      const renderer = makeRenderer()

      setupGuestContextMenu({
        browserTabId,
        guest,
        resolveRenderer: () => renderer
      })

      triggerContextMenu(guest, { x: 100, y: 200 })
      rendererSendMock.mockClear()

      triggerMouseEvent('left', 'mouseMove')

      expect(rendererSendMock).not.toHaveBeenCalled()
    })
  })
})
