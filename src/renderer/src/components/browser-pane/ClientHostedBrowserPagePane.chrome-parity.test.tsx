// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BrowserCertificateFailure,
  BrowserPage
} from '../../../../shared/browser-workspace-types'
import type { BrowserApi } from '../../../../preload/api/browser-api'
import type {
  BrowserContextMenuRequestedEvent,
  BrowserPermissionDeniedEvent
} from '../../../../shared/browser-guest-events'
import type {
  BrowserHistoryNavigateCommand,
  BrowserPageCommandTarget
} from '../../../../shared/browser-page-command-target'
import type { BrowserPageSiteDisplay } from '../../../../shared/browser-site-display'
import {
  normalizeBrowserPageZoomLevel,
  type BrowserPageZoomCommand
} from '../../../../shared/browser-page-zoom'

const toastMocks = vi.hoisted(() => ({
  loading: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  message: vi.fn()
}))
vi.mock('sonner', () => ({ toast: toastMocks }))

const mocks = vi.hoisted(() => ({ attach: vi.fn() }))
vi.mock('./browser-client-page-renderer-installation', () => ({
  attachBrowserClientPageToViewport: mocks.attach
}))

import { useAppStore } from '@/store'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeAnnotation } from '@/store/slices/browser-annotation-test-fixture'
import { installClientHostedPaneApi, paneChannel } from './client-hosted-browser-pane-test-rig'
import { ClientHostedBrowserPagePane } from './ClientHostedBrowserPagePane'

const PLACEMENT = {
  kind: 'client' as const,
  browserHostClientId: 'host-a',
  browserHostGeneration: 3,
  pageHostGeneration: 7
}

// Why: the chords are Cmd on macOS and Ctrl everywhere else, so the platform cannot be left to
// whatever the test runner reports.
const MAC_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'

let contextMenu = paneChannel<BrowserContextMenuRequestedEvent>()
let contextMenuDismissed = paneChannel<{ browserPageId: string }>()
let permissionDenied = paneChannel<BrowserPermissionDeniedEvent>()
let findRequests = paneChannel<void>()
let historyNavigate = paneChannel<BrowserHistoryNavigateCommand>()
let reloadRequests = paneChannel<BrowserPageCommandTarget>()
let hardReloadRequests = paneChannel<BrowserPageCommandTarget>()
let zoomRequests = paneChannel<BrowserPageZoomCommand>()
let openDevTools = vi.fn(async () => true)
let copyImageAt = vi.fn(async () => true)
let zoomPage = vi.fn(async (): Promise<BrowserPageSiteDisplay | null> => null)
let proceedCertificate = vi.fn(async () => ({ ok: true as const }))
let openUrl = vi.fn(async () => {})
let writeClipboardText = vi.fn(async () => {})
const selectExtensionContextMenuItem = vi.fn(async () => true)

beforeEach(() => {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: MAC_USER_AGENT })
  contextMenu = paneChannel()
  contextMenuDismissed = paneChannel()
  permissionDenied = paneChannel()
  findRequests = paneChannel()
  historyNavigate = paneChannel()
  reloadRequests = paneChannel()
  hardReloadRequests = paneChannel()
  zoomRequests = paneChannel()
  openDevTools = vi.fn(async () => true)
  copyImageAt = vi.fn(async () => true)
  zoomPage = vi.fn(async () => ({
    site: 'example.com',
    zoomLevel: normalizeBrowserPageZoomLevel(1),
    siteHasZoom: true,
    colorScheme: null
  }))
  proceedCertificate = vi.fn(async () => ({ ok: true as const }))
  openUrl = vi.fn(async () => {})
  writeClipboardText = vi.fn(async () => {})
  installClientHostedPaneApi({
    browser: {
      onContextMenuRequested: contextMenu.subscribe,
      onContextMenuDismissed: contextMenuDismissed.subscribe,
      selectExtensionContextMenuItem,
      onPermissionDenied: permissionDenied.subscribe,
      openDevTools,
      copyImageAt,
      proceedCertificate,
      zoomPage
    },
    ui: {
      onFindInBrowserPage: (_source: unknown, callback: () => void) =>
        findRequests.subscribe(callback),
      onBrowserHistoryNavigate: historyNavigate.subscribe,
      onReloadBrowserPage: reloadRequests.subscribe,
      onHardReloadBrowserPage: hardReloadRequests.subscribe,
      onZoomBrowserPage: zoomRequests.subscribe,
      writeClipboardText
    },
    shell: { openUrl }
  })
  useAppStore.setState({ browserCertificateFailuresByPageId: {} })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ClientHostedBrowserPagePane chrome parity', () => {
  it('selects a checkbox in an extension submenu using the issued page capability', () => {
    renderPane()
    const id = 'bd058957-ac6b-4c7e-9915-c5c5016d10fe'
    act(() =>
      contextMenu.emit(
        contextMenuEvent({
          extensionMenu: {
            id,
            rows: [
              {
                title: 'Example extension',
                enabled: true,
                type: 'normal',
                checked: false,
                children: [
                  {
                    title: 'Enabled',
                    type: 'checkbox',
                    checked: true,
                    enabled: true,
                    command: 0,
                    children: []
                  }
                ]
              }
            ]
          }
        })
      )
    )
    const submenu = screen.getByRole('menuitem', { name: 'Example extension' })
    submenu.focus()
    fireEvent.keyDown(submenu, { key: 'ArrowRight' })
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Enabled', checked: true }))
    expect(selectExtensionContextMenuItem).toHaveBeenCalledWith({
      browserPageId: 'page-a',
      id,
      command: 0
    })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('opens the shared context menu for its own page and acts on the retained guest', () => {
    const { webview } = renderPane()

    act(() => contextMenu.emit(contextMenuEvent({ browserPageId: 'page-b' })))
    expect(screen.queryByTestId('browser-context-menu')).toBeNull()

    act(() => contextMenu.emit(contextMenuEvent()))
    expect(screen.getByTestId('browser-context-menu')).not.toBeNull()

    act(() => screen.getByRole('menuitem', { name: 'Back' }).click())
    expect(webview.goBack).toHaveBeenCalledTimes(1)

    act(() => contextMenu.emit(contextMenuEvent()))
    act(() => screen.getByRole('menuitem', { name: 'Inspect' }).click())
    expect(openDevTools).toHaveBeenCalledWith({
      browserPageId: 'page-a',
      inspectAt: { x: 10, y: 10 }
    })

    act(() => contextMenu.emit(contextMenuEvent()))
    act(() => screen.getByRole('menuitem', { name: 'Copy Page URL' }).click())
    expect(writeClipboardText).toHaveBeenCalledWith('https://example.internal/app')
  })

  it('shows what was clicked instead of page actions, and runs edits on the guest', () => {
    const { webview } = renderPane()
    const editable = {
      canUndo: false,
      canRedo: false,
      canCut: false,
      canCopy: false,
      canPaste: true,
      canSelectAll: true,
      spelling: { suggestions: ['quick'], misspelledWord: 'quikc' }
    }
    const menuLabels = (): (string | null)[] =>
      screen.getAllByRole('menuitem').map((item) => item.textContent)

    act(() => contextMenu.emit(contextMenuEvent({ x: 30, y: 40, editable })))
    expect(menuLabels()).not.toContain('Back')
    expect(screen.getByRole('menuitem', { name: 'Cut' })).toHaveProperty('disabled', true)
    act(() => screen.getByRole('menuitem', { name: 'quick' }).click())
    expect(webview.replaceMisspelling).toHaveBeenCalledWith('quick')

    act(() => contextMenu.emit(contextMenuEvent({ editable })))
    act(() => screen.getByRole('menuitem', { name: 'Paste' }).click())
    expect(webview.paste).toHaveBeenCalledTimes(1)

    act(() =>
      contextMenu.emit(
        contextMenuEvent({
          x: 30,
          y: 40,
          image: { url: 'data:image/png;base64,AA', canCopy: true }
        })
      )
    )
    // Why: a data: image has no URL a tab can load on its own.
    expect(menuLabels()).not.toContain('Open Image in New Tab')
    act(() => screen.getByRole('menuitem', { name: 'Copy Image' }).click())
    expect(copyImageAt).toHaveBeenCalledWith({ browserPageId: 'page-a', point: { x: 30, y: 40 } })
  })

  it('opens Find from the chord in chrome and from the chord forwarded out of the guest', () => {
    renderPane()
    expect(screen.queryByPlaceholderText('Find in page...')).toBeNull()

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })
      )
    })
    expect(screen.getByPlaceholderText('Find in page...')).not.toBeNull()

    act(() => screen.getByTitle('Close').click())
    expect(screen.queryByPlaceholderText('Find in page...')).toBeNull()

    act(() => findRequests.emit(undefined))
    expect(screen.getByPlaceholderText('Find in page...')).not.toBeNull()
  })

  it('closes Find on a full navigation', () => {
    const { webview } = renderPane()
    vi.mocked(webview.findInPage).mockReturnValueOnce(1)

    act(() => findRequests.emit(undefined))
    fireEvent.change(screen.getByPlaceholderText('Find in page...'), {
      target: { value: 'needle' }
    })
    fireEvent.keyDown(screen.getByPlaceholderText('Find in page...'), { key: 'Enter' })
    act(() =>
      webview.dispatchEvent(
        Object.assign(new Event('found-in-page'), {
          result: { requestId: 1, activeMatchOrdinal: 1, matches: 3, finalUpdate: true }
        })
      )
    )
    expect(screen.getByText('1 of 3')).not.toBeNull()

    act(() =>
      webview.dispatchEvent(
        Object.assign(new Event('did-navigate'), { url: 'https://example.internal/next' })
      )
    )

    expect(screen.queryByPlaceholderText('Find in page...')).toBeNull()
    expect(screen.queryByText('1 of 3')).toBeNull()
  })

  it('keeps Find open for an in-page navigation', () => {
    const { webview } = renderPane()
    act(() => findRequests.emit(undefined))

    act(() =>
      webview.dispatchEvent(
        Object.assign(new Event('did-navigate-in-page'), {
          url: 'https://example.internal/app#section',
          isMainFrame: true
        })
      )
    )

    expect(screen.getByPlaceholderText('Find in page...')).not.toBeNull()
  })

  it('reloads and hard-reloads the retained guest from the forwarded chords', () => {
    const { webview } = renderPane()

    // A split sibling's chord must not reach this pane.
    act(() => reloadRequests.emit({ browserPageId: 'page-b' }))
    act(() => hardReloadRequests.emit({ browserPageId: 'page-b' }))
    expect(webview.reload).not.toHaveBeenCalled()
    expect(webview.reloadIgnoringCache).not.toHaveBeenCalled()

    act(() => reloadRequests.emit({ browserPageId: 'page-a' }))
    expect(webview.reload).toHaveBeenCalledTimes(1)
    expect(webview.reloadIgnoringCache).not.toHaveBeenCalled()

    act(() => hardReloadRequests.emit({ browserPageId: 'page-a' }))
    expect(webview.reloadIgnoringCache).toHaveBeenCalledTimes(1)
  })

  it('walks history from the forwarded chords', () => {
    const { webview } = renderPane()

    act(() => historyNavigate.emit({ browserPageId: 'page-b', direction: 'back' }))
    expect(webview.goBack).not.toHaveBeenCalled()

    act(() => historyNavigate.emit({ browserPageId: 'page-a', direction: 'back' }))
    act(() => historyNavigate.emit({ browserPageId: 'page-a', direction: 'forward' }))

    expect(webview.goBack).toHaveBeenCalledTimes(1)
    expect(webview.goForward).toHaveBeenCalledTimes(1)
  })

  it('zooms its own page and shows the level main settled on', async () => {
    renderPane()
    expect(screen.queryByText('125%')).toBeNull()

    act(() => zoomRequests.emit({ browserPageId: 'page-b', direction: 'in' }))
    act(() => zoomRequests.emit({ browserPageId: 'page-a', direction: 'in' }))

    expect(zoomPage.mock.calls).toEqual([[{ browserPageId: 'page-a', direction: 'in' }]])
    await waitFor(() =>
      expect(screen.getAllByRole('status').map((status) => status.textContent)).toContain('125%')
    )
  })

  it('offers Proceed Anyway on a certificate failure and sends it to the local session', () => {
    const loadError = {
      code: -202,
      description: 'ERR_CERT_AUTHORITY_INVALID',
      validatedUrl: 'https://selfsigned.internal/'
    }
    useAppStore.setState({
      browserCertificateFailuresByPageId: { 'page-a': certificateFailure() }
    })
    renderPane({ loadError })

    act(() => screen.getByText('Proceed Anyway (Unsafe)').click())

    expect(proceedCertificate).toHaveBeenCalledWith({
      browserPageId: 'page-a',
      challengeId: 'challenge-1'
    })
  })

  it('drops the retained guest from layout while the failure overlay stands', () => {
    const { webview } = renderPane()
    expect(webview.style.display).toBe('flex')

    cleanup()
    const failed = renderPane({
      loadError: { code: -105, description: 'ERR_NAME_NOT_RESOLVED', validatedUrl: 'https://x/' }
    })
    expect(failed.webview.style.display).toBe('none')
  })

  it('drives the guest from the find bar rather than only rendering it', () => {
    const { webview } = renderPane()

    act(() => findRequests.emit(undefined))
    act(() => {
      fireEvent.change(screen.getByPlaceholderText('Find in page...'), {
        target: { value: 'needle' }
      })
    })
    act(() => {
      fireEvent.keyDown(screen.getByPlaceholderText('Find in page...'), { key: 'Enter' })
    })

    expect(webview.findInPage).toHaveBeenCalledWith(
      'needle',
      expect.objectContaining({ forward: true })
    )
  })

  // Why: the toolbar button is Stop mid-load; passing the plain 'reload' trigger would restart the
  // navigation the user is trying to cancel.
  it('stops an in-flight load from the toolbar button', () => {
    const { webview } = renderPane({ loading: true })

    act(() => screen.getByRole('button', { name: 'Stop' }).click())

    expect(webview.stop).toHaveBeenCalledTimes(1)
    expect(webview.reload).not.toHaveBeenCalled()
  })

  it('titles a navigation optimistically instead of leaving the tab on New Tab', () => {
    const { onUpdatePageState } = renderPane()

    const addressBar = screen.getByRole('combobox')
    act(() => {
      fireEvent.change(addressBar, { target: { value: 'https://example.internal/next' } })
    })
    act(() => {
      fireEvent.submit(addressBar.closest('form') ?? addressBar)
    })

    expect(onUpdatePageState).toHaveBeenCalledWith(
      'page-a',
      expect.objectContaining({ title: 'https://example.internal/next' })
    )
  })

  // Why: a Kagi private-session link carries an account bearer token, and the store and address bar
  // are both persisted surfaces.
  it('keeps a Kagi session token out of the stored page and the address bar', () => {
    const { onUpdatePageState, webview } = renderPane()

    const addressBar = screen.getByRole('combobox')
    act(() => {
      fireEvent.change(addressBar, {
        target: { value: 'https://kagi.com/search?q=quirky&token=secret-token' }
      })
    })
    act(() => {
      fireEvent.submit(addressBar.closest('form') ?? addressBar)
    })

    const stored = onUpdatePageState.mock.calls.at(-1)?.[1] as { title: string }
    expect(stored.title).not.toContain('secret-token')
    expect((addressBar as HTMLInputElement).value).not.toContain('secret-token')
    // The guest still gets the real link — redaction is about what Quirky keeps, not what loads.
    expect(webview.loadURL).toHaveBeenCalledWith(
      'https://kagi.com/search?q=quirky&token=secret-token'
    )
  })

  // Why: an unattached pane has no guest to reload, so the load-failure overlay's actions would be
  // dead buttons stacked on the notice that actually explains the situation.
  it('shows only the unavailable notice when the guest never attached', () => {
    renderPane(
      {
        loadError: { code: -105, description: 'ERR_NAME_NOT_RESOLVED', validatedUrl: 'https://x/' }
      },
      { attaches: false }
    )

    expect(screen.getByText('This tab runs on your server')).not.toBeNull()
    // 'Copy Address' belongs to the load-failure overlay alone; the toolbar's own button reads
    // 'Retry' whenever a loadError stands, attached or not.
    expect(screen.queryByRole('button', { name: 'Copy Address' })).toBeNull()
  })

  it('says so when the page asks for a permission Quirky denied', () => {
    renderPane()

    act(() =>
      permissionDenied.emit({
        browserPageId: 'page-a',
        permission: 'media',
        origin: 'https://example.internal'
      })
    )

    expect(toastMocks.message).toHaveBeenCalledWith(
      'https://example.internal asked for camera or microphone access, and Quirky denied it.',
      { id: 'browser-permission-denied:page-a:media' }
    )
  })

  it('ignores a permission denial belonging to another page', () => {
    renderPane()

    act(() =>
      permissionDenied.emit({
        browserPageId: 'page-b',
        permission: 'media',
        origin: 'https://example.internal'
      })
    )

    expect(toastMocks.message).not.toHaveBeenCalled()
  })

  it('copies a multi-pick and clears it only after a successful cut', async () => {
    const first = makeAnnotation('page-a').payload
    const second = { ...first, target: { ...first.target, selector: '#second' } }
    const write = vi.fn(async (_text: string) => {})
    const awaitGrabSelection = vi
      .fn<BrowserApi['awaitGrabSelection']>()
      .mockImplementationOnce(async ({ opId }) => ({
        opId,
        kind: 'selected',
        payload: first,
        additive: true
      }))
      .mockImplementationOnce(async ({ opId }) => ({
        opId,
        kind: 'selected',
        payload: second,
        additive: true
      }))
      .mockImplementation(() => Promise.withResolvers<never>().promise)
    Object.assign(window.api.browser, {
      setGrabMode: async () => ({ ok: true }),
      cancelGrab: async () => true,
      awaitGrabSelection
    })
    Object.assign(window.api.ui, { writeClipboardText: write })
    renderPane()
    fireEvent.click(screen.getByRole('button', { name: 'Toggle annotation tools' }))
    const secondSelection = await screen.findByRole('button', { name: 'Remove element 2' })
    fireEvent.click(screen.getByRole('button', { name: 'Copy selected elements' }))
    await waitFor(() => expect(write).toHaveBeenCalledWith(expect.stringContaining('#second')))
    expect(secondSelection.isConnected).toBe(true)

    fireEvent.keyDown(screen.getByRole('toolbar', { name: 'Browser annotation tools' }), {
      key: 'ч',
      code: 'KeyX',
      metaKey: true
    })
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Selected elements' })).toBeNull()
    )
    expect(write).toHaveBeenCalledTimes(2)
    expect(
      screen.getByRole('button', { name: 'Toggle annotation tools' }).getAttribute('aria-pressed')
    ).toBe('true')
  })

  it('keeps a draft mounted across keyboard retargets and clears it on a document navigation', async () => {
    const setGrabMode = vi.fn<BrowserApi['setGrabMode']>().mockResolvedValue({ ok: true })
    const cancelGrab = vi.fn<BrowserApi['cancelGrab']>().mockResolvedValue(true)
    const awaitGrabSelection = vi.fn<BrowserApi['awaitGrabSelection']>(async ({ opId }) => ({
      opId,
      kind: 'selected',
      payload: makeAnnotation('page-a').payload
    }))
    const setAnnotationViewportBridge = vi
      .fn<BrowserApi['setAnnotationViewportBridge']>()
      .mockResolvedValue(true)
    const oldPayload = makeAnnotation('page-a').payload
    const target = {
      ...oldPayload.target,
      accessibility: { ...oldPayload.target.accessibility, accessibleName: 'Retargeted element' }
    }
    Object.assign(window.api.browser, {
      setGrabMode,
      cancelGrab,
      awaitGrabSelection,
      setAnnotationViewportBridge,
      navigateGrabSelection: async () => ({ ok: true, payload: { ...oldPayload, target } }),
      captureSelectionScreenshot: async () => ({ ok: false, reason: 'fixture' })
    })
    const { webview } = renderPane()

    fireEvent.keyDown(screen.getByRole('button', { name: 'More annotate tools' }), { key: 'Enter' })
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /^Annotate page element\b/ }))
    const comment = await screen.findByRole('textbox', { name: 'Annotation comment' })
    fireEvent.change(comment, { target: { value: 'Keep this note' } })
    fireEvent.keyDown(screen.getByRole('toolbar', { name: 'Browser annotation tools' }), {
      key: 'ArrowUp'
    })
    await screen.findByText('Retargeted element')
    expect(screen.getByRole('textbox', { name: 'Annotation comment' })).toBe(comment)
    expect(comment).toHaveProperty('value', 'Keep this note')
    const [armed] = setGrabMode.mock.calls[0]
    expect(armed).toMatchObject({
      browserPageId: 'page-a',
      enabled: true,
      paletteKeys: true,
      requestId: expect.any(String)
    })
    expect(setAnnotationViewportBridge).toHaveBeenLastCalledWith(
      expect.objectContaining({ browserPageId: 'page-a', emitViewport: true })
    )

    fireEvent(
      webview,
      Object.assign(new Event('did-start-navigation'), {
        isInPlace: false,
        isMainFrame: true,
        url: 'https://example.internal/app'
      })
    )

    expect(screen.queryByRole('textbox', { name: 'Annotation comment' })).toBeNull()
    expect(cancelGrab).toHaveBeenCalledWith({ browserPageId: 'page-a', requestId: armed.requestId })
    expect(setAnnotationViewportBridge).toHaveBeenLastCalledWith(
      expect.objectContaining({ browserPageId: 'page-a', enabled: false })
    )
  })
})

function certificateFailure(): BrowserCertificateFailure {
  return {
    browserPageId: 'page-a',
    challengeId: 'challenge-1',
    origin: 'https://selfsigned.internal',
    error: 'ERR_CERT_AUTHORITY_INVALID',
    errorCode: -202,
    canProceed: true
  } as BrowserCertificateFailure
}

function contextMenuEvent(
  overrides: Partial<BrowserContextMenuRequestedEvent> = {}
): BrowserContextMenuRequestedEvent {
  return {
    browserPageId: 'page-a',
    x: 10,
    y: 10,
    screenX: 10,
    screenY: 10,
    pageUrl: 'https://example.internal/app',
    linkUrl: null,
    selectionText: '',
    canGoBack: true,
    canGoForward: false,
    editable: null,
    image: null,
    ...overrides
  }
}

function renderPane(
  overrides: Partial<BrowserPage> = {},
  options: { attaches?: boolean } = {}
): {
  webview: Electron.WebviewTag & { setZoomLevel: ReturnType<typeof vi.fn> }
  onUpdatePageState: ReturnType<typeof vi.fn>
} {
  const webview = createWebview()
  const onUpdatePageState = vi.fn()
  mocks.attach.mockReturnValue(
    options.attaches === false
      ? null
      : { webview, detach: vi.fn(), nextMetadataRevision: vi.fn(() => 1) }
  )
  render(
    <TooltipProvider>
      <ClientHostedBrowserPagePane
        browserTab={page(overrides)}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={PLACEMENT}
        isActive
        onUpdatePageState={onUpdatePageState}
        onSetUrl={vi.fn()}
      />
    </TooltipProvider>
  )
  return { onUpdatePageState, webview }
}

function page(overrides: Partial<BrowserPage> = {}): BrowserPage {
  return {
    id: 'page-a',
    workspaceId: 'workspace-a',
    worktreeId: 'worktree-a',
    url: 'https://example.internal/app',
    title: 'App',
    loading: false,
    faviconUrl: null,
    canGoBack: true,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    ...overrides
  }
}

function createWebview(): Electron.WebviewTag & { setZoomLevel: ReturnType<typeof vi.fn> } {
  const webview = document.createElement('webview') as Electron.WebviewTag & {
    setZoomLevel: ReturnType<typeof vi.fn>
  }
  Object.assign(webview, {
    getURL: vi.fn(() => 'https://example.internal/app'),
    getTitle: vi.fn(() => 'App'),
    isLoading: vi.fn(() => false),
    canGoBack: vi.fn(() => true),
    canGoForward: vi.fn(() => false),
    getWebContentsId: vi.fn(() => 42),
    getZoomLevel: vi.fn(() => 0),
    setZoomLevel: vi.fn(),
    focus: vi.fn(),
    blur: vi.fn(),
    goBack: vi.fn(),
    goForward: vi.fn(),
    paste: vi.fn(),
    replaceMisspelling: vi.fn(),
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    stop: vi.fn(),
    findInPage: vi.fn(),
    stopFindInPage: vi.fn(),
    loadURL: vi.fn(async () => {})
  })
  return webview
}
