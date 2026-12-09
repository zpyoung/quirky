import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { BrowserPageFeedbackBadge } from './assemble-chrome/browser-page-feedback-badge'
import { useBrowserAgentCursor } from './agent-cursor/use-browser-agent-cursor'
import { BrowserLinkStatusBubble } from './assemble-chrome/browser-link-status-bubble'
import { useAppStore } from '@/store'
import type { BrowserLoadError } from '../../../../shared/browser-workspace-types'
import {
  readBrowserClientPageGuestMetadataIfLive,
  createBrowserClientPageLoadFailureHandler
} from './browser-client-page-guest-metadata'
import {
  forgetBrowserClientPageMetadataReports,
  startBrowserClientPageMetadataPublisher
} from './browser-client-page-metadata-reporting'
import { attachBrowserClientPageToViewport } from './browser-client-page-renderer-installation'
import { useBrowserClientHostedPopupNotices } from './browser-client-hosted-popup-notices'
import { useBrowserClientHostedPermissionNotices } from './browser-client-hosted-permission-notices'
import { useClientHostedBrowserIntroTour } from './use-client-hosted-browser-intro-tour'
import { ClientHostedBrowserUnavailableNotice } from './client-hosted-browser-unavailable-notice'
import { watchBrowserClientPageGuestLoss } from './host-guest/browser-client-page-guest-loss'
import { useRestoredClientHostedRecoveryWindow } from './restored-client-hosted-recovery-window'
import { useClientHostedBrowserAnnotate } from './annotate/use-client-hosted-browser-annotate'
import BrowserFind from './assemble-chrome/BrowserFind'
import { BrowserChromeToolbar } from './assemble-chrome/browser-chrome-toolbar'
import { RemoteHostBrowserControlBanner } from './assemble-chrome/remote-host-browser-control-banner'
import { BrowserPageStateChips } from './assemble-chrome/browser-address-chips'
import { BrowserReloadControl } from './assemble-chrome/browser-reload-control'
import BrowserAddressBar from './assemble-chrome/BrowserAddressBar'
import { BrowserToolbarMenu } from './assemble-chrome/BrowserToolbarMenu'
import { BrowserPageContextMenu } from './assemble-chrome/browser-page-context-menu'
import { useClientHostedBrowserProfileId } from './use-client-hosted-browser-profile-id'
import { useBrowserPageChromeFocus } from './assemble-chrome/use-browser-page-chrome-focus'
import { useBrowserAddressBarEditSession } from './assemble-chrome/use-browser-address-bar-edit-session'
import { useBrowserPageFindShortcuts } from './assemble-chrome/use-browser-page-find-shortcuts'
import { useWebviewGuestFocus } from './assemble-chrome/browser-page-guest-focus'
import { RemoteRuntimeEgressIndicator } from './assemble-chrome/browser-egress-indicator'
import { useBrowserPageWebviewShortcuts } from './host-guest/use-browser-page-webview-shortcuts'
import { useBrowserPageZoomFeedback } from './host-guest/use-browser-page-zoom-feedback'
import { isPageDocumentNavigationStart } from './host-guest/browser-page-webview-navigation-handlers'
import { ClientHostedBrowserLoadFailure } from './client-hosted-browser-load-failure'
import { useClientHostedPageUrlSubmission } from './navigate/use-client-hosted-page-url-submission'
import { convertBrowserPageToWorkspaceDoc } from '@/lib/file-preview'
import { isBlankBrowserUrl } from '@/lib/browser-palette-search'
import { BrowserNewTabPage } from './new-tab/BrowserNewTabPage'
import { useBrowserPageReloadActions } from './navigate/use-browser-page-reload-actions'
import { resolveActiveBrowserLoadFailure } from './navigate/browser-load-failure-for-url'
import { createGuestHistoryVisitCounter } from './client-hosted-guest-history'
import { consumeBrowserPageDeferredNavigation } from './navigate/browser-page-deferred-navigation'
import {
  browserNavigationLeavesFaviconOrigin,
  pickDisplayableFaviconUrl
} from '../../../../shared/browser-favicon-url'
import {
  getBrowserDisplayTitle,
  isChromiumErrorPage,
  toDisplayUrl
} from './describe-page/browser-page-url-display'
import type { ClientHostedBrowserPagePaneProps } from './describe-page/browser-page-types'
import {
  applyViewportPresetSizeStyles,
  BROWSER_DEVTOOLS_DOCK_SPLIT_CLASS_NAME,
  readBrowserPageViewportScrollState
} from './host-guest/browser-page-viewport'
import { useBrowserPageViewportScrollReporting } from './host-guest/use-browser-page-viewport-scroll-reporting'
import {
  browserViewportPresetToOverride,
  getBrowserViewportPreset
} from '../../../../shared/browser-viewport-presets'
import { BrowserDevToolsDock } from './devtools-dock/BrowserDevToolsDock'
import { useBrowserDevToolsDockPageFlex } from './devtools-dock/browser-devtools-docked-pages'

export function ClientHostedBrowserPagePane({
  browserTab,
  workspaceId,
  runtimeEnvironmentId,
  worktreeId,
  placement,
  isActive,
  chromeShortcutScope,
  onUpdatePageState,
  onSetUrl
}: ClientHostedBrowserPagePaneProps): React.JSX.Element {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const viewportPresetId = browserTab.viewportPresetId ?? null
  const browserProfileId = useClientHostedBrowserProfileId(browserTab.id)
  const devToolsPageFlex = useBrowserDevToolsDockPageFlex(browserTab.id)
  const webviewRef = useRef<Electron.WebviewTag | null>(null)
  const addressBarInputRef = useRef<HTMLInputElement | null>(null)
  // Why: a worktree switch unmounts this pane while main keeps the guest, so the failure has to
  // be seeded from the stored page — a fresh null here reads as "no failure" and the next sync
  // writes that back, which also deletes the page's certificate record.
  const activeLoadFailureRef = useRef<BrowserLoadError | null>(browserTab.loadError ?? null)
  const browserTabUrlRef = useRef(browserTab.url)
  const faviconUrlRef = useRef(browserTab.faviconUrl)
  const onUpdatePageStateRef = useRef(onUpdatePageState)
  const isActiveRef = useRef(isActive)
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const updatePageStateFromGuest = useEffectEvent(onUpdatePageState)
  const setUrlFromGuest = useEffectEvent(onSetUrl)
  const addBrowserHistoryEntry = useAppStore((s) => s.addBrowserHistoryEntry)
  const recordHistoryFromGuest = useEffectEvent(addBrowserHistoryEntry)
  const browserHostClientId = placement?.browserHostClientId ?? null
  const browserHostGeneration = placement?.browserHostGeneration ?? null
  const pageHostGeneration = placement?.pageHostGeneration ?? null
  const restoredPageUnrecovered = useRestoredClientHostedRecoveryWindow({
    browserPageId: browserTab.id,
    environmentId: runtimeEnvironmentId,
    placementPending: placement === null
  })
  // Why: a client-hosted guest is created by main's host runtime, so there is no local guest to
  // recreate — a lost one is page unavailability, whose panel offers the reopen-on-server escape.
  const retryGuestRecoveryRef = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    browserTabUrlRef.current = browserTab.url
    onUpdatePageStateRef.current = onUpdatePageState
    isActiveRef.current = isActive
    retryGuestRecoveryRef.current = () => {
      onUpdatePageState(browserTab.id, { loading: false })
      setAttachmentError('browser_client_page_guest_unavailable')
    }
  }, [browserTab.id, browserTab.url, isActive, onUpdatePageState])

  const guestFocus = useWebviewGuestFocus(webviewRef)
  const shortcutOwner = { browserTabId: browserTab.id, workspaceId, isActive, chromeShortcutScope }
  const { startAddressBarFocusGrab } = useBrowserPageChromeFocus({
    ...shortcutOwner,
    addressBarInputRef,
    guestFocus
  })
  // Why the order matters: this resumes an interrupted edit in a layout effect, and the attach
  // effect below syncs the bar to the guest's URL through the setter it hands back. Called after
  // the attach effect, the resume would land on a bar that has already been overwritten.
  const { addressBarValue, setAddressBarValue, setAddressBarValueFromPage, addressBarEditSession } =
    useBrowserAddressBarEditSession({
      pageId: browserTab.id,
      url: browserTab.url,
      addressBarInputRef,
      startAddressBarFocusGrab
    })
  const zoom = useBrowserPageZoomFeedback()
  const reload = useBrowserPageReloadActions({
    browserTab,
    webviewRef,
    retryGuestRecoveryRef,
    onUpdatePageStateRef
  })

  useBrowserClientHostedPopupNotices(browserTab.id)
  useBrowserClientHostedPermissionNotices(browserTab.id)
  // Why: the tour points at controls that cannot work yet, and recording the interaction is a
  // one-way write that would burn the tour on a pane the user has not really seen.
  useClientHostedBrowserIntroTour(isActive && !attachmentError && placement !== null)
  useBrowserPageFindShortcuts({
    ...shortcutOwner,
    setFindOpen
  })
  useBrowserPageWebviewShortcuts({
    ...shortcutOwner,
    isActiveRef,
    webviewRef,
    showBrowserZoomFeedback: zoom.showBrowserZoomFeedback,
    reloadWebviewOrRecoverGuest: reload.reloadWebviewOrRecoverGuest
  })

  const navigateToUrl = useClientHostedPageUrlSubmission({
    browserTabId: browserTab.id,
    worktreeId,
    webviewRef,
    activeLoadFailureRef,
    onUpdatePageState,
    setAddressBarValue
  })
  const runDeferredNavigation = useEffectEvent(navigateToUrl)
  // The guest lives in a body-level host that paints above the pane, so the cursor joins it there.
  const getAgentCursorHost = useCallback(
    () => webviewRef.current?.parentElement ?? null,
    [webviewRef]
  )
  useBrowserAgentCursor(browserTab.id, webviewRef, getAgentCursorHost)

  const unavailable = Boolean(attachmentError) || restoredPageUnrecovered
  const showFailureOverlay = !unavailable && Boolean(browserTab.loadError)
  const showNewTab = isBlankBrowserUrl(browserTab.url)
  const {
    bindGuest: bindAnnotationGuest,
    banner,
    tools,
    overlays
  } = useClientHostedBrowserAnnotate({
    browserTab,
    workspaceId,
    worktreeId,
    runtimeEnvironmentId,
    placement,
    isActive,
    chromeShortcutScope,
    webviewRef,
    viewportRef,
    unavailable,
    showFailureOverlay,
    showNewTab
  })

  useLayoutEffect(() => {
    const content = viewportRef.current
    if (scroller && content) {
      applyViewportPresetSizeStyles(
        { scroller, content },
        getBrowserViewportPreset(viewportPresetId)
      )
    }
  }, [scroller, viewportPresetId])
  useBrowserPageViewportScrollReporting(browserTab.id, scroller, viewportPresetId)
  useEffect(() => {
    return scroller
      ? window.api.ui.onScrollBrowserPage?.((event) => {
          if (event.browserPageId === browserTab.id) {
            scroller.scrollLeft += event.deltaX
            scroller.scrollTop += event.deltaY
          }
        })
      : undefined
  }, [browserTab.id, scroller])

  const applyGuestViewport = useEffectEvent((afterNavigation: boolean) => {
    const preset = getBrowserViewportPreset(viewportPresetId)
    if (!preset && !afterNavigation) {
      return
    }
    void window.api.browser
      .setViewportOverride({
        browserPageId: browserTab.id,
        override: preset ? browserViewportPresetToOverride(preset) : null
      })
      .then(() => {
        if (scroller?.isConnected) {
          window.api.browser.reportViewportScrollState?.({
            browserPageId: browserTab.id,
            state: readBrowserPageViewportScrollState(scroller)
          })
        }
      })
  })

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    // Wait for host adoption before attaching an optimistic page the registry has not seen.
    if (
      !viewport ||
      pageHostGeneration === null ||
      browserHostClientId === null ||
      browserHostGeneration === null
    ) {
      return
    }
    let attachment: ReturnType<typeof attachBrowserClientPageToViewport>
    try {
      attachment = attachBrowserClientPageToViewport(
        { browserPageId: browserTab.id, pageHostGeneration },
        viewport
      )
    } catch (error) {
      setAttachmentError(error instanceof Error ? error.message : 'browser_client_page_unavailable')
      return
    }
    if (!attachment) {
      setAttachmentError('browser_client_page_renderer_unavailable')
      return
    }
    const webview = attachment.webview
    // Guest loss uses the existing recovery notice and clears pending loading state.
    let releaseGuest = (): void => attachment.detach()
    const guestLoss = watchBrowserClientPageGuestLoss({
      webview,
      webviewRef,
      browserPageId: browserTab.id,
      pageHostGeneration,
      onLost: () => {
        releaseGuest()
        retryGuestRecoveryRef.current()
      }
    })
    // Main can destroy the guest while its tag still holds the stale id.
    const attachedMetadata = readBrowserClientPageGuestMetadataIfLive(webview)
    if (!attachedMetadata) {
      guestLoss.lose('unreadable')
      return guestLoss.dispose()
    }
    const publisher = startBrowserClientPageMetadataPublisher({
      browserPageId: browserTab.id,
      environmentId: runtimeEnvironmentId,
      placement: {
        kind: 'client',
        browserHostClientId,
        browserHostGeneration,
        pageHostGeneration
      },
      nextRevision: attachment.nextMetadataRevision
    })
    const savedDestinationUrl = !isBlankBrowserUrl(browserTabUrlRef.current)
      ? browserTabUrlRef.current
      : null
    let hasCommittedNavigation =
      !isBlankBrowserUrl(attachedMetadata.url) && !isChromiumErrorPage(attachedMetadata.url)
    webviewRef.current = webview
    applyGuestViewport(false)
    setAttachmentError(null)
    const unbindAnnotationDocument = bindAnnotationGuest(webview, attachedMetadata.url)
    // Reconcile restored failures once; failed navigations this session may never commit a URL.
    const effectiveAttachedUrl =
      !hasCommittedNavigation && savedDestinationUrl ? savedDestinationUrl : attachedMetadata.url
    activeLoadFailureRef.current = resolveActiveBrowserLoadFailure(
      activeLoadFailureRef.current,
      effectiveAttachedUrl
    )
    const countsHistoryVisit = createGuestHistoryVisitCounter()
    let faviconPageUrl = savedDestinationUrl ?? effectiveAttachedUrl
    const clearFaviconOnOriginChange = (url: string): void => {
      if (
        faviconUrlRef.current &&
        url !== faviconPageUrl &&
        browserNavigationLeavesFaviconOrigin(faviconPageUrl, url)
      ) {
        faviconUrlRef.current = null
        updatePageStateFromGuest(browserTab.id, { faviconUrl: null })
      }
    }
    const syncNavigation = (event?: Event): void => {
      const eventUrl = (event as (Event & { url?: string }) | undefined)?.url
      const metadata = readBrowserClientPageGuestMetadataIfLive(webview, eventUrl)
      if (!metadata) {
        guestLoss.lose('unreadable')
        return
      }
      const guestIsErrorPage = isChromiumErrorPage(metadata.url)
      const guestIsBlank = isBlankBrowserUrl(metadata.url)
      const awaitingRestoredCommit =
        savedDestinationUrl !== null && !hasCommittedNavigation && guestIsBlank
      // A commit is a successful load; did-stop-loading must preserve the preceding did-fail-load overlay.
      if (event?.type === 'did-navigate' && !guestIsErrorPage && !awaitingRestoredCommit) {
        if (!guestIsBlank) {
          hasCommittedNavigation = true
        }
        activeLoadFailureRef.current = null
        setFindOpen(false)
      }
      const activeLoadFailure = activeLoadFailureRef.current
      // Why: keep a restored or saved non-blank destination intact until a real navigation commits,
      // and never overwrite it with bootstrap about:blank or chrome-error:// after a failed load.
      if (
        awaitingRestoredCommit ||
        guestIsErrorPage ||
        (activeLoadFailure !== null && guestIsBlank)
      ) {
        updatePageStateFromGuest(browserTab.id, {
          loading: activeLoadFailure ? false : metadata.loading,
          canGoBack: metadata.canGoBack,
          canGoForward: metadata.canGoForward,
          loadError: activeLoadFailure
        })
        return
      }
      clearFaviconOnOriginChange(metadata.url)
      faviconPageUrl = metadata.url
      // URL writes clear certificate challenges, so preserve them while a failure stands.
      if (!activeLoadFailure) {
        setUrlFromGuest(browserTab.id, metadata.url, {
          preserveLoadError: true
        })
      }
      updatePageStateFromGuest(browserTab.id, {
        title: metadata.title,
        loading: metadata.loading,
        canGoBack: metadata.canGoBack,
        canGoForward: metadata.canGoForward,
        loadError: activeLoadFailure
      })
      publisher.publish(metadata)
      // Address-bar suggestions use the client's URL history, including client-hosted pages.
      recordHistoryFromGuest(
        metadata.url,
        getBrowserDisplayTitle(metadata.title, metadata.url),
        faviconUrlRef.current ?? undefined,
        { bump: countsHistoryVisit(event?.type, metadata.url) }
      )
      setAddressBarValueFromPage(toDisplayUrl(metadata.url))
    }
    const onStart = (event: Electron.DidStartNavigationEvent): void => {
      if (!isPageDocumentNavigationStart(event)) {
        return
      }
      clearFaviconOnOriginChange(event.url)
      // Why: a standing failure (and its auto-retry) stays up until a load commits or fails anew.
      updatePageStateFromGuest(browserTab.id, { loading: true })
      const startMetadata = readBrowserClientPageGuestMetadataIfLive(webview, undefined, true)
      if (!startMetadata) {
        guestLoss.lose('unreadable')
        return
      }
      if (
        savedDestinationUrl !== null &&
        !hasCommittedNavigation &&
        isBlankBrowserUrl(startMetadata.url)
      ) {
        return
      }
      publisher.publish(startMetadata)
    }
    const onRedirect = (event: Electron.DidRedirectNavigationEvent): void => {
      if (isPageDocumentNavigationStart(event)) {
        clearFaviconOnOriginChange(event.url)
      }
    }
    const onFavicon = (event: Electron.PageFaviconUpdatedEvent): void => {
      const faviconUrl = pickDisplayableFaviconUrl(event.favicons)
      if (faviconUrl === faviconUrlRef.current) {
        return
      }
      const metadata = readBrowserClientPageGuestMetadataIfLive(webview)
      if (!metadata) {
        guestLoss.lose('unreadable')
        return
      }
      if (
        metadata.url !== faviconPageUrl ||
        isBlankBrowserUrl(metadata.url) ||
        isChromiumErrorPage(metadata.url)
      ) {
        return
      }
      faviconUrlRef.current = faviconUrl
      updatePageStateFromGuest(browserTab.id, { faviconUrl })
      if (faviconUrl) {
        recordHistoryFromGuest(
          metadata.url,
          getBrowserDisplayTitle(metadata.title, metadata.url),
          faviconUrl,
          { bump: false }
        )
      }
    }
    const onFailLoad = createBrowserClientPageLoadFailureHandler(
      webview,
      () => guestLoss.lose('unreadable'),
      (loadError) => {
        activeLoadFailureRef.current = loadError
        updatePageStateFromGuest(browserTab.id, { loading: false, loadError })
      }
    )
    const onDomReady = () => applyGuestViewport(true)
    const cleanupGuest = (): void => {
      webview.removeEventListener('did-start-navigation', onStart)
      webview.removeEventListener('did-redirect-navigation', onRedirect)
      webview.removeEventListener('did-stop-loading', syncNavigation)
      webview.removeEventListener('did-navigate', syncNavigation)
      webview.removeEventListener('did-navigate-in-page', syncNavigation)
      webview.removeEventListener('page-title-updated', syncNavigation)
      webview.removeEventListener('page-favicon-updated', onFavicon)
      webview.removeEventListener('did-fail-load', onFailLoad)
      webview.removeEventListener('dom-ready', onDomReady)
      unbindAnnotationDocument()
      guestLoss.dispose()
      publisher.dispose()
      forgetBrowserClientPageMetadataReports(browserTab.id)
      attachment.detach()
    }
    releaseGuest = cleanupGuest
    webview.addEventListener('did-start-navigation', onStart)
    webview.addEventListener('did-redirect-navigation', onRedirect)
    webview.addEventListener('did-stop-loading', syncNavigation)
    webview.addEventListener('did-navigate', syncNavigation)
    webview.addEventListener('did-navigate-in-page', syncNavigation)
    webview.addEventListener('page-title-updated', syncNavigation)
    webview.addEventListener('page-favicon-updated', onFavicon)
    webview.addEventListener('did-fail-load', onFailLoad)
    webview.addEventListener('dom-ready', onDomReady)
    syncNavigation()
    // Resume navigation submitted before host adoption.
    const deferredUrl = consumeBrowserPageDeferredNavigation(browserTab.id)
    if (deferredUrl) {
      runDeferredNavigation(deferredUrl)
    }
    return cleanupGuest
  }, [
    browserTab.id,
    browserHostClientId,
    browserHostGeneration,
    pageHostGeneration,
    runtimeEnvironmentId,
    setAddressBarValueFromPage,
    bindAnnotationGuest
  ])

  // Why the unrecovered case reads not-loading: nothing is coming, and a loading cue nobody
  // will ever stop is the one state this pane must not sit in.
  const loading = !restoredPageUnrecovered && (placement === null || browserTab.loading)

  return (
    <div
      className="relative flex h-full min-h-0 flex-1 flex-col bg-background"
      data-browser-page-pane-id={browserTab.id}
    >
      {/* IPC-driven context menu in a Portal so position:fixed escapes ancestor transform/backdrop-filter containing blocks. */}
      <BrowserPageContextMenu
        browserPageId={browserTab.id}
        worktreeId={worktreeId}
        canGoBack={browserTab.canGoBack}
        canGoForward={browserTab.canGoForward}
        webviewRef={webviewRef}
        onReload={() => reload.reloadWebviewOrRecoverGuest(false)}
      />
      <div data-contextual-tour-target="client-hosted-browser-controls">
        <BrowserChromeToolbar
          closeTabOwner={{ worktreeId, browserPageId: browserTab.id }}
          controls={{
            canGoBack: browserTab.canGoBack,
            canGoForward: browserTab.canGoForward,
            goBack: () => webviewRef.current?.goBack(),
            goForward: () => webviewRef.current?.goForward(),
            reload: () => reload.runReloadTrigger('button'),
            navigate: navigateToUrl
          }}
          addressSlot={
            <BrowserAddressBar
              pageId={browserTab.id}
              value={addressBarValue}
              onChange={setAddressBarValue}
              onSubmit={() => navigateToUrl(addressBarValue)}
              onNavigate={navigateToUrl}
              onOpenWorkspaceDoc={(docLocation) =>
                convertBrowserPageToWorkspaceDoc(browserTab.id, docLocation)
              }
              inputRef={addressBarInputRef}
              editSession={addressBarEditSession}
              leadingIcon={
                <RemoteRuntimeEgressIndicator
                  runtimeEnvironmentId={runtimeEnvironmentId}
                  presentation="client-hosted"
                />
              }
              trailing={
                <BrowserPageStateChips
                  browserPageId={browserTab.id}
                  url={browserTab.url}
                  viewportPresetId={viewportPresetId}
                  isActive={isActive}
                />
              }
              loading={loading}
              loadFailed={browserTab.loadError !== null}
            />
          }
          reloadControl={
            <BrowserReloadControl
              menuOpen={reload.reloadMenuOpen}
              onMenuOpenChange={reload.setReloadMenuOpen}
              label={reload.reloadButtonLabel}
              showStop={reload.reloadButtonLabelKind === 'stop'}
              showShortcutHint={reload.reloadButtonLabelKind === 'reload'}
              reloadShortcut={reload.reloadShortcut}
              hardReloadShortcut={reload.hardReloadShortcut}
              onPrimary={() => reload.runReloadTrigger('button')}
              onReload={() => reload.runReloadTrigger('reload')}
              onHardReload={() => reload.runReloadTrigger('hard-reload')}
            />
          }
          elementTools={tools.tools}
          markup={tools.markup}
          notes={tools.notes}
          overflowMenu={(overflow) => (
            <BrowserToolbarMenu
              currentProfileId={browserProfileId}
              workspaceId={workspaceId}
              worktreeId={worktreeId}
              browserPageId={browserTab.id}
              viewportPresetId={viewportPresetId}
              onDestroyWebview={() => {}}
              isActive={isActive}
              isBlankTab={showNewTab}
              pageActions={{
                onFind: () => setFindOpen(true),
                onHardReload: () => reload.runReloadTrigger('hard-reload'),
                onOpenDevTools: () =>
                  void window.api.browser.openDevTools({ browserPageId: browserTab.id }),
                onOpenExternal: showNewTab
                  ? null
                  : () => void window.api.shell.openUrl(browserTab.url)
              }}
              clientHostEnvironmentId={runtimeEnvironmentId}
              overflow={overflow}
            />
          )}
        />
      </div>
      {isActive ? <RemoteHostBrowserControlBanner browserPageId={browserTab.id} /> : null}
      {banner}
      <div className={BROWSER_DEVTOOLS_DOCK_SPLIT_CLASS_NAME}>
        <div
          className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-background"
          style={devToolsPageFlex === null ? undefined : { flex: devToolsPageFlex }}
        >
          <div
            ref={setScroller}
            data-browser-page-scroller=""
            className="scrollbar-sleek absolute inset-0 overflow-hidden"
          >
            <div ref={viewportRef} className="relative mx-auto h-full w-full">
              {overlays}
            </div>
          </div>
          <BrowserPageFeedbackBadge ref={zoom.feedbackBadgeRef} />
          <BrowserFind
            browserPageId={browserTab.id}
            isOpen={findOpen}
            onClose={() => setFindOpen(false)}
            webviewRef={webviewRef}
            guestGeneration={pageHostGeneration}
          />
          <BrowserLinkStatusBubble browserPageId={browserTab.id} />
          {showFailureOverlay ? (
            <ClientHostedBrowserLoadFailure
              browserTab={browserTab}
              isActive={isActive}
              onRetry={() => reload.runReloadTrigger('reload')}
            />
          ) : null}
          {unavailable ? (
            <ClientHostedBrowserUnavailableNotice
              runtimeEnvironmentId={runtimeEnvironmentId}
              worktreeId={worktreeId}
              lastCommittedUrl={browserTab.url}
              placementHostClientId={browserHostClientId}
            />
          ) : showNewTab ? (
            <BrowserNewTabPage
              worktreeId={worktreeId}
              onOpenUrl={navigateToUrl}
              serversElsewhere
              importProfileId={browserProfileId}
              importClientHostedPage={{
                environmentId: runtimeEnvironmentId,
                browserPageId: browserTab.id
              }}
            />
          ) : null}
        </div>
        {devToolsPageFlex === null ? null : <BrowserDevToolsDock browserPageId={browserTab.id} />}
      </div>
    </div>
  )
}
