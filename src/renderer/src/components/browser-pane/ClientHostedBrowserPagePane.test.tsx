// @vitest-environment happy-dom
import { act, cleanup, render as renderWithProviders, screen } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserPage } from '../../../../shared/browser-workspace-types'

const mocks = vi.hoisted(() => ({
  attach: vi.fn(),
  publishMetadata: vi.fn(),
  createBrowserTab: vi.fn(async () => true),
  restoredPageUnrecovered: false,
  addressBar: {
    current: null as {
      value: string
      onNavigate: (value: string) => void
      inputRef: React.RefObject<HTMLInputElement | null>
    } | null
  }
}))

vi.mock('@/runtime/web-runtime-browser-creation', () => ({
  createWebRuntimeSessionBrowserTab: mocks.createBrowserTab
}))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), loading: vi.fn(), message: vi.fn() }
}))

const PLACEMENT = {
  kind: 'client' as const,
  browserHostClientId: 'host-a',
  browserHostGeneration: 3,
  pageHostGeneration: 7
}

vi.mock('./browser-client-page-renderer-installation', () => ({
  attachBrowserClientPageToViewport: mocks.attach
}))

vi.mock('./restored-client-hosted-recovery-window', () => ({
  useRestoredClientHostedRecoveryWindow: () => mocks.restoredPageUnrecovered
}))

vi.mock('./assemble-chrome/BrowserAddressBar', () => ({
  // Suggestions and select-on-focus are the shared bar's own suites; what matters here is that
  // the pane hands it the ref the chrome focus rules aim at.
  default: (props: {
    value: string
    onNavigate: (value: string) => void
    inputRef: React.RefObject<HTMLInputElement | null>
  }) => {
    mocks.addressBar.current = props
    return <input aria-label="Address" ref={props.inputRef} value={props.value} readOnly />
  }
}))

import { useAppStore } from '@/store'
import { normalizeBrowserNavigationUrl } from '../../../../shared/browser-url'
import { requestBrowserFocus } from './host-guest/browser-focus'
import { installClientHostedPaneApi } from './client-hosted-browser-pane-test-rig'
import { ClientHostedBrowserPagePane } from './ClientHostedBrowserPagePane'

function render(ui: React.ReactElement) {
  return renderWithProviders(ui, { wrapper: TooltipProvider })
}

describe('ClientHostedBrowserPagePane', () => {
  beforeEach(() => {
    mocks.attach.mockReset()
    mocks.restoredPageUnrecovered = false
    mocks.publishMetadata.mockReset().mockResolvedValue({ status: 'published', accepted: true })
    // Download, popup and permission notices subscribe on mount; each has its own suite.
    installClientHostedPaneApi({ browser: { publishClientPageMetadata: mocks.publishMetadata } })
  })
  afterEach(() => cleanup())

  it('attaches the exact retained guest once and keeps focus changes local', () => {
    const { webview, focus } = createWebview()
    const detach = vi.fn()
    mocks.attach.mockReturnValue(retainedAttachment(webview, detach))
    const onUpdatePageState = vi.fn()
    const onSetUrl = vi.fn()
    const view = render(
      <ClientHostedBrowserPagePane
        browserTab={page()}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={PLACEMENT}
        isActive={false}
        onUpdatePageState={onUpdatePageState}
        onSetUrl={onSetUrl}
      />
    )

    expect(mocks.attach).toHaveBeenCalledTimes(1)
    expect(mocks.attach).toHaveBeenCalledWith(
      { browserPageId: 'page-a', pageHostGeneration: 7 },
      expect.any(HTMLElement)
    )
    view.rerender(
      <ClientHostedBrowserPagePane
        browserTab={page()}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={PLACEMENT}
        isActive
        onUpdatePageState={onUpdatePageState}
        onSetUrl={onSetUrl}
      />
    )

    expect(mocks.attach).toHaveBeenCalledTimes(1)
    expect(focus).toHaveBeenCalledTimes(1)
    view.unmount()
    expect(detach).toHaveBeenCalledTimes(1)
  })

  it('updates local chrome from guest navigation without remote stream work', () => {
    const { webview, setUrl, setTitle } = createWebview()
    mocks.attach.mockReturnValue(retainedAttachment(webview))
    const onUpdatePageState = vi.fn()
    const onSetUrl = vi.fn()
    render(
      <ClientHostedBrowserPagePane
        browserTab={page()}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={PLACEMENT}
        isActive
        onUpdatePageState={onUpdatePageState}
        onSetUrl={onSetUrl}
      />
    )
    onUpdatePageState.mockClear()
    onSetUrl.mockClear()
    setUrl('https://remote.internal/path')
    setTitle('Remote page')

    act(() => webview.dispatchEvent(new Event('did-navigate')))

    expect(onSetUrl).toHaveBeenCalledWith('page-a', 'https://remote.internal/path', {
      preserveLoadError: true
    })
    expect(onUpdatePageState).toHaveBeenCalledWith(
      'page-a',
      expect.objectContaining({
        title: 'Remote page',
        loading: false,
        canGoBack: true,
        canGoForward: false
      })
    )
    expect((screen.getByLabelText('Address') as HTMLInputElement).value).toBe(
      'https://remote.internal/path'
    )
  })

  it('searches non-URL address input like the local pane instead of forcing a host', () => {
    const { webview } = createWebview()
    mocks.attach.mockReturnValue(retainedAttachment(webview))
    const onUpdatePageState = vi.fn()
    render(
      <ClientHostedBrowserPagePane
        browserTab={page()}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={PLACEMENT}
        isActive
        onUpdatePageState={onUpdatePageState}
        onSetUrl={vi.fn()}
      />
    )

    act(() => mocks.addressBar.current?.onNavigate('google maps'))
    expect(webview.loadURL).toHaveBeenCalledWith('https://www.google.com/search?q=google%20maps')

    onUpdatePageState.mockClear()
    act(() => mocks.addressBar.current?.onNavigate('javascript:alert(1)'))
    expect(webview.loadURL).toHaveBeenCalledTimes(1)
    expect(onUpdatePageState).toHaveBeenCalledWith(
      'page-a',
      expect.objectContaining({
        loadError: expect.objectContaining({
          description: 'Enter a valid http(s) or localhost URL.'
        })
      })
    )
  })

  it('surfaces main-frame load failures and ignores aborted races', () => {
    const { webview } = createWebview()
    mocks.attach.mockReturnValue(retainedAttachment(webview))
    const onUpdatePageState = vi.fn()
    const view = render(
      <ClientHostedBrowserPagePane
        browserTab={page()}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={PLACEMENT}
        isActive
        onUpdatePageState={onUpdatePageState}
        onSetUrl={vi.fn()}
      />
    )
    onUpdatePageState.mockClear()

    act(() =>
      webview.dispatchEvent(
        Object.assign(new Event('did-fail-load'), {
          errorCode: -3,
          errorDescription: 'ERR_ABORTED',
          validatedURL: 'https://replaced.internal/',
          isMainFrame: true
        })
      )
    )
    expect(onUpdatePageState).not.toHaveBeenCalled()

    act(() =>
      webview.dispatchEvent(
        Object.assign(new Event('did-fail-load'), {
          errorCode: -105,
          errorDescription: 'ERR_NAME_NOT_RESOLVED',
          validatedURL: 'https://google%20maps/',
          isMainFrame: true
        })
      )
    )
    const loadError = {
      code: -105,
      description: 'ERR_NAME_NOT_RESOLVED',
      validatedUrl: 'https://google%20maps/'
    }
    expect(onUpdatePageState).toHaveBeenCalledWith('page-a', { loading: false, loadError })
    // Why: did-stop-loading follows did-fail-load and must not wipe the failure.
    onUpdatePageState.mockClear()
    act(() => webview.dispatchEvent(new Event('did-stop-loading')))
    expect(onUpdatePageState).toHaveBeenCalledWith('page-a', expect.objectContaining({ loadError }))

    view.rerender(
      <ClientHostedBrowserPagePane
        browserTab={{ ...page(), loadError }}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={PLACEMENT}
        isActive
        onUpdatePageState={onUpdatePageState}
        onSetUrl={vi.fn()}
      />
    )
    // Why: after chrome-error://, reload() only refreshes the error page — retry must force
    // navigation back to the attempted URL, exactly as the local pane's Retry does.
    act(() => screen.getByText('Retry').click())
    expect(webview.reload).not.toHaveBeenCalled()
    expect(webview.src).toBe(normalizeBrowserNavigationUrl(loadError.validatedUrl))
  })

  it('offers Open on server without a stale load-failure surface until the restored page attaches', () => {
    mocks.restoredPageUnrecovered = true
    const browserTab = {
      ...page(),
      url: 'https://remote.internal/failed',
      loadError: {
        code: -120,
        description: 'ERR_SOCKS_CONNECTION_FAILED',
        validatedUrl: 'https://remote.internal/failed'
      }
    }
    const pane = (placement: typeof PLACEMENT | null) => (
      <ClientHostedBrowserPagePane
        browserTab={browserTab}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={placement}
        isActive
        onUpdatePageState={vi.fn()}
        onSetUrl={vi.fn()}
      />
    )
    const view = render(pane(null))

    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Open on server' }).disabled).toBe(
      false
    )
    expect(screen.queryByText('Retry', { selector: 'button' })).toBeNull()

    const { webview, setUrl } = createWebview()
    setUrl(browserTab.url)
    mocks.attach.mockReturnValue(retainedAttachment(webview))
    mocks.restoredPageUnrecovered = false
    view.rerender(pane(PLACEMENT))

    expect(screen.queryByRole('button', { name: 'Open on server' })).toBeNull()
    expect(screen.getByText('Retry', { selector: 'button' })).toBeTruthy()
  })

  it('shows exact-generation unavailability without creating a fallback guest', () => {
    mocks.attach.mockReturnValue(null)

    render(
      <ClientHostedBrowserPagePane
        browserTab={page()}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={{ ...PLACEMENT, pageHostGeneration: 8 }}
        isActive
        onUpdatePageState={vi.fn()}
        onSetUrl={vi.fn()}
      />
    )

    expect(mocks.attach).toHaveBeenCalledTimes(1)
    expect(screen.getByText('This tab runs on your server')).not.toBeNull()
    expect(document.querySelector('webview')).toBeNull()
  })

  it('escapes an unrenderable page to a NEW server-placed page at its last committed URL', async () => {
    mocks.attach.mockReturnValue(null)
    mocks.createBrowserTab.mockClear()

    render(
      <ClientHostedBrowserPagePane
        browserTab={{ ...page(), url: 'https://remote.internal/path' }}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={PLACEMENT}
        isActive
        onUpdatePageState={vi.fn()}
        onSetUrl={vi.fn()}
      />
    )

    expect(screen.getByText(/Sign-in state may differ/)).not.toBeNull()
    await act(async () => {
      screen.getByRole('button', { name: 'Open on server' }).click()
    })

    expect(mocks.createBrowserTab).toHaveBeenCalledWith({
      worktreeId: 'worktree-a',
      environmentId: 'environment-a',
      url: 'https://remote.internal/path',
      placementPreference: 'server',
      focusOnCreate: true
    })
  })

  it('requests the one-time intro tour on the first active client-hosted page', async () => {
    const { useAppStore } = await import('@/store')
    const prior = {
      persistedUIReady: useAppStore.getState().persistedUIReady,
      contextualToursSeenIds: useAppStore.getState().contextualToursSeenIds,
      activeContextualTourId: useAppStore.getState().activeContextualTourId
    }
    useAppStore.setState({
      persistedUIReady: true,
      contextualToursSeenIds: [],
      activeContextualTourId: null
    })
    const { webview } = createWebview()
    mocks.attach.mockReturnValue(retainedAttachment(webview))
    try {
      render(
        <ClientHostedBrowserPagePane
          browserTab={page()}
          workspaceId="workspace-a"
          chromeShortcutScope="focused"
          runtimeEnvironmentId="environment-a"
          worktreeId="worktree-a"
          placement={PLACEMENT}
          isActive={true}
          onUpdatePageState={vi.fn()}
          onSetUrl={vi.fn()}
        />
      )
      // Why: happy-dom rects are zero-sized and the tour gate requires a measurable target.
      const target = document.querySelector<HTMLElement>(
        '[data-contextual-tour-target="client-hosted-browser-controls"]'
      )
      expect(target).not.toBeNull()
      target!.getBoundingClientRect = () => new DOMRect(0, 0, 400, 32)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(useAppStore.getState().activeContextualTourId).toBe('client-hosted-browser')
    } finally {
      useAppStore.setState(prior)
    }
  })

  it('never re-requests the intro tour once it has been seen', async () => {
    const { useAppStore } = await import('@/store')
    const prior = {
      persistedUIReady: useAppStore.getState().persistedUIReady,
      contextualToursSeenIds: useAppStore.getState().contextualToursSeenIds,
      activeContextualTourId: useAppStore.getState().activeContextualTourId
    }
    useAppStore.setState({
      persistedUIReady: true,
      contextualToursSeenIds: ['client-hosted-browser'],
      activeContextualTourId: null
    })
    const { webview } = createWebview()
    mocks.attach.mockReturnValue(retainedAttachment(webview))
    try {
      render(
        <ClientHostedBrowserPagePane
          browserTab={page()}
          workspaceId="workspace-a"
          chromeShortcutScope="focused"
          runtimeEnvironmentId="environment-a"
          worktreeId="worktree-a"
          placement={PLACEMENT}
          isActive={true}
          onUpdatePageState={vi.fn()}
          onSetUrl={vi.fn()}
        />
      )
      // Why: same measurable target as the positive case — only seenIds differs.
      const target = document.querySelector<HTMLElement>(
        '[data-contextual-tour-target="client-hosted-browser-controls"]'
      )
      expect(target).not.toBeNull()
      target!.getBoundingClientRect = () => new DOMRect(0, 0, 400, 32)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(useAppStore.getState().activeContextualTourId).toBeNull()
    } finally {
      useAppStore.setState(prior)
    }
  })

  it('publishes full guest metadata through the exact runtime placement', async () => {
    const { webview, setUrl, setTitle } = createWebview()
    mocks.attach.mockReturnValue(retainedAttachment(webview))
    render(
      <ClientHostedBrowserPagePane
        browserTab={page()}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={PLACEMENT}
        isActive
        onUpdatePageState={vi.fn()}
        onSetUrl={vi.fn()}
      />
    )
    setUrl('https://remote.internal/path')
    setTitle('Remote page')

    act(() => webview.dispatchEvent(new Event('did-navigate')))

    await vi.waitFor(() => expect(mocks.publishMetadata).toHaveBeenCalledTimes(2))
    expect(mocks.publishMetadata).toHaveBeenLastCalledWith({
      environmentId: 'environment-a',
      params: {
        browserHostClientId: 'host-a',
        browserHostGeneration: 3,
        browserPageId: 'page-a',
        pageHostGeneration: 7,
        revision: 2,
        url: 'https://remote.internal/path',
        title: 'Remote page',
        loading: false,
        canGoBack: true,
        canGoForward: false
      }
    })
  })

  it('keeps a restored destination intact while a freshly mounted guest is still at about:blank', async () => {
    const { webview, setUrl, setTitle } = createWebview()
    mocks.attach.mockReturnValue(retainedAttachment(webview))
    const onUpdatePageState = vi.fn()
    const onSetUrl = vi.fn()
    const restoredTab = {
      ...page(),
      url: 'https://restored.internal/dashboard',
      title: 'Dashboard',
      loading: true
    }

    render(
      <ClientHostedBrowserPagePane
        browserTab={restoredTab}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={PLACEMENT}
        isActive
        onUpdatePageState={onUpdatePageState}
        onSetUrl={onSetUrl}
      />
    )

    expect(onSetUrl).not.toHaveBeenCalled()
    expect(mocks.publishMetadata).not.toHaveBeenCalled()
    expect(screen.getByLabelText<HTMLInputElement>('Address').value).toBe(
      'https://restored.internal/dashboard'
    )

    act(() =>
      webview.dispatchEvent(
        Object.assign(new Event('did-start-navigation'), {
          isMainFrame: true,
          isInPlace: false,
          url: 'https://restored.internal/dashboard'
        })
      )
    )
    expect(mocks.publishMetadata).not.toHaveBeenCalled()

    act(() =>
      webview.dispatchEvent(
        Object.assign(new Event('did-fail-load'), {
          errorCode: -106,
          errorDescription: 'ERR_INTERNET_DISCONNECTED',
          validatedURL: 'https://restored.internal/dashboard',
          isMainFrame: true
        })
      )
    )
    act(() => webview.dispatchEvent(new Event('did-stop-loading')))

    expect(onSetUrl).not.toHaveBeenCalled()
    expect(mocks.publishMetadata).not.toHaveBeenCalled()
    expect(screen.getByLabelText<HTMLInputElement>('Address').value).toBe(
      'https://restored.internal/dashboard'
    )

    setUrl('https://restored.internal/dashboard')
    setTitle('Dashboard')
    act(() => webview.dispatchEvent(new Event('did-navigate')))

    expect(onSetUrl).toHaveBeenCalledWith('page-a', 'https://restored.internal/dashboard', {
      preserveLoadError: true
    })
    await vi.waitFor(() => expect(mocks.publishMetadata).toHaveBeenCalledTimes(1))
    expect(mocks.publishMetadata).toHaveBeenLastCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({
          url: 'https://restored.internal/dashboard',
          title: 'Dashboard'
        })
      })
    )
  })
})

describe('ClientHostedBrowserPagePane address bar parity', () => {
  let frameCallbacks: FrameRequestCallback[] = []

  beforeEach(() => {
    frameCallbacks = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frameCallbacks.push(callback)
      return frameCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    installClientHostedPaneApi()
    useAppStore.setState({
      browserUrlHistory: [],
      pendingAddressBarFocusByPageId: {},
      pendingAddressBarFocusByTabId: {}
    })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  function flushFrames(cycles = 8): void {
    for (let index = 0; index < cycles; index += 1) {
      const pending = frameCallbacks
      frameCallbacks = []
      for (const callback of pending) {
        callback(0)
      }
    }
  }

  it('opens a new blank tab in the address bar instead of handing focus to the guest', () => {
    const { webview, focus } = createWebview()
    mocks.attach.mockReturnValue(retainedAttachment(webview))
    useAppStore.setState({
      pendingAddressBarFocusByPageId: { 'page-a': true },
      pendingAddressBarFocusByTabId: { 'page-a': true }
    })

    render(
      <ClientHostedBrowserPagePane
        browserTab={page()}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={PLACEMENT}
        isActive
        onUpdatePageState={vi.fn()}
        onSetUrl={vi.fn()}
      />
    )
    act(() => flushFrames())

    const input = screen.getByLabelText('Address') as HTMLInputElement
    expect(document.activeElement).toBe(input)
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(input.value.length)
    expect(focus).not.toHaveBeenCalled()
  })

  it('still hands focus to the guest when the tab opens on a real page', () => {
    const { webview, focus, setUrl } = createWebview()
    // Why: the attach is mocked, so place the guest where the real attach would put it.
    document.body.appendChild(webview)
    setUrl('https://remote.internal/path')
    mocks.attach.mockReturnValue(retainedAttachment(webview))

    render(
      <ClientHostedBrowserPagePane
        browserTab={page()}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={PLACEMENT}
        isActive
        onUpdatePageState={vi.fn()}
        onSetUrl={vi.fn()}
      />
    )
    act(() => flushFrames())

    expect(focus).toHaveBeenCalledTimes(1)
    expect(document.activeElement).not.toBe(screen.getByLabelText('Address'))
  })

  it('gives the guest focus back after the palette hands the address bar a turn', () => {
    const { webview, focus, setUrl } = createWebview()
    // Why: the attach is mocked, so place the guest where the real attach would put it.
    document.body.appendChild(webview)
    setUrl('https://remote.internal/path')
    mocks.attach.mockReturnValue(retainedAttachment(webview))
    const renderPane = (isActive: boolean): React.JSX.Element => (
      <ClientHostedBrowserPagePane
        browserTab={page()}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={PLACEMENT}
        isActive={isActive}
        onUpdatePageState={vi.fn()}
        onSetUrl={vi.fn()}
      />
    )
    const view = render(renderPane(true))
    act(() => flushFrames())
    focus.mockClear()

    // Why: dismissing Cmd+J on a browser surface re-requests address-bar focus, and this pane
    // has none of the local pane's load handlers to clear the latch afterwards.
    for (let cycle = 0; cycle < 3; cycle += 1) {
      act(() => requestBrowserFocus({ pageId: 'page-a', target: 'address-bar' }))
      act(() => flushFrames())
      expect(document.activeElement).toBe(screen.getByLabelText('Address'))
      view.rerender(renderPane(false))
      view.rerender(renderPane(true))
      act(() => flushFrames())
      expect(focus).toHaveBeenCalledTimes(cycle + 1)
    }
  })

  it('takes focus off the guest itself when the chord claims the address bar', () => {
    // Why: the chord is Cmd+L on macOS and Ctrl+L everywhere else, so the platform can't be left
    // to whatever the test runner reports.
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
    })
    const { webview, blur, setUrl } = createWebview()
    setUrl('https://remote.internal/path')
    mocks.attach.mockReturnValue(retainedAttachment(webview))
    render(
      <ClientHostedBrowserPagePane
        browserTab={page()}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={PLACEMENT}
        isActive
        onUpdatePageState={vi.fn()}
        onSetUrl={vi.fn()}
      />
    )
    act(() => flushFrames())

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'l', metaKey: true, bubbles: true, cancelable: true })
      )
    })

    // Why: the guest is its own WebContents, so focusing a renderer input leaves it holding
    // keyboard focus until it is told to let go.
    expect(blur).toHaveBeenCalled()
    expect(document.activeElement).toBe(screen.getByLabelText('Address'))
  })

  it('updates This-device history when the icon arrives and clears it on cross-origin navigation', () => {
    const { webview, setUrl, setTitle } = createWebview()
    mocks.attach.mockReturnValue(retainedAttachment(webview))
    render(
      <ClientHostedBrowserPagePane
        browserTab={page()}
        workspaceId="workspace-a"
        chromeShortcutScope="focused"
        runtimeEnvironmentId="environment-a"
        worktreeId="worktree-a"
        placement={PLACEMENT}
        isActive
        onUpdatePageState={vi.fn()}
        onSetUrl={vi.fn()}
      />
    )
    // Why: the initial sync sees about:blank, which never belongs in history.
    expect(useAppStore.getState().browserUrlHistory).toHaveLength(0)

    setUrl('https://remote.internal/docs')
    setTitle('Remote docs')
    act(() => webview.dispatchEvent(new Event('did-navigate')))
    const faviconUrl = 'https://remote.internal/icon.png'
    act(() =>
      webview.dispatchEvent(
        Object.assign(new Event('page-favicon-updated'), { favicons: [faviconUrl] })
      )
    )

    setUrl('https://other.internal/')
    setTitle('Other')
    act(() => webview.dispatchEvent(new Event('did-navigate')))

    expect(
      useAppStore
        .getState()
        .browserUrlHistory.map((entry) => [entry.url, entry.faviconUrl, entry.visitCount])
    ).toEqual([
      ['https://other.internal/', undefined, 1],
      ['https://remote.internal/docs', faviconUrl, 1]
    ])
  })
})

function page(): BrowserPage {
  return {
    id: 'page-a',
    workspaceId: 'workspace-a',
    worktreeId: 'worktree-a',
    url: 'about:blank',
    title: 'New Tab',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1
  }
}

function createWebview(): {
  webview: Electron.WebviewTag
  focus: ReturnType<typeof vi.fn>
  blur: ReturnType<typeof vi.fn>
  setUrl(url: string): void
  setTitle(title: string): void
} {
  const webview = document.createElement('webview') as Electron.WebviewTag
  let url = 'about:blank'
  let title = 'New Tab'
  // Why: a real <webview> becomes activeElement when focused; focus code checks for that.
  webview.tabIndex = -1
  const focus = vi.fn(() => HTMLElement.prototype.focus.call(webview))
  const blur = vi.fn(() => HTMLElement.prototype.blur.call(webview))
  Object.assign(webview, {
    // An attached guest has a WebContents id; focus waits for one.
    getWebContentsId: vi.fn(() => 7),
    getURL: vi.fn(() => url),
    getTitle: vi.fn(() => title),
    isLoading: vi.fn(() => false),
    canGoBack: vi.fn(() => true),
    canGoForward: vi.fn(() => false),
    focus,
    blur,
    goBack: vi.fn(),
    goForward: vi.fn(),
    reload: vi.fn(),
    loadURL: vi.fn(async () => {})
  })
  return {
    webview,
    focus,
    blur,
    setUrl: (nextUrl) => {
      url = nextUrl
    },
    setTitle: (nextTitle) => {
      title = nextTitle
    }
  }
}

function retainedAttachment(webview: Electron.WebviewTag, detach = vi.fn()) {
  let revision = 0
  return {
    webview,
    detach,
    nextMetadataRevision: vi.fn(() => ++revision)
  }
}
