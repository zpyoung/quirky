import { normalizeBrowserNavigationUrl } from '../../../../../shared/browser-url'
import {
  discardKagiPrivateInitialNavigation,
  takeKagiPrivateInitialNavigation
} from '@/lib/kagi-private-initial-navigation'
import { QUIRKY_BROWSER_BLANK_URL } from '../../../../../shared/constants'
import { parkBrowserPageViewport } from './browser-page-viewport'
import { subscribeBrowserSystemResume } from './browser-system-resume'
import {
  isBrowserPageRendererRecoveryPending,
  moveFocusToRendererBeforeWebviewDetach
} from './webview-registry'
import type { AttachBrowserPageWebviewArgs } from './attach-browser-page-webview'
import { createBrowserPageWebviewGuestSession } from './browser-page-webview-guest-session'
import { createBrowserPageWebviewLoadingHandlers } from './browser-page-webview-loading-handlers'
import { createBrowserPageWebviewNavigationHandlers } from './browser-page-webview-navigation-handlers'

export function bindBrowserPageWebviewListeners({
  container,
  webview,
  needsInitialNavigation,
  onContainerDragOver,
  onContainerDrop,
  dismissAddressBarSuggestions,
  args
}: {
  container: HTMLDivElement
  webview: Electron.WebviewTag
  needsInitialNavigation: boolean
  onContainerDragOver: (event: globalThis.DragEvent) => void
  onContainerDrop: (event: globalThis.DragEvent) => void
  dismissAddressBarSuggestions: () => void
  args: AttachBrowserPageWebviewArgs
}): () => void {
  const {
    browserTabId,
    browserTabUrl,
    workspaceId,
    worktreeId,
    sessionProfileId,
    webviewRef,
    isPaintableRef,
    guestRecoveryPendingRef,
    browserTabUrlRef,
    addressBarValueRef,
    activeLoadFailureRef,
    recoveryNavigationValidationRef,
    keepAddressBarFocusRef,
    viewportPresetIdRef,
    onUpdatePageStateRef,
    setGuestRecoveryGeneration,
    focusAddressBarNow,
    syncNavigationState,
    annotationViewportBridge,
    faviconUrlRef,
    addressBarInputRef,
    lastKnownWebviewUrlRef,
    onSetUrlRef,
    setAddressBarValue,
    addBrowserHistoryEntryRef,
    initialBrowserUrlRef,
    validateVisibleGuestRegistrationRef,
    retryGuestRecoveryRef,
    setFindOpen
  } = args

  const { guestRecovery, handleDidAttach, handleDomReady, handleGuestDestroyed } =
    createBrowserPageWebviewGuestSession({
      webview,
      browserTabId,
      workspaceId,
      worktreeId,
      sessionProfileId,
      webviewRef,
      isPaintableRef,
      guestRecoveryPendingRef,
      browserTabUrlRef,
      addressBarValueRef,
      activeLoadFailureRef,
      recoveryNavigationValidationRef,
      keepAddressBarFocusRef,
      viewportPresetIdRef,
      onUpdatePageStateRef,
      setGuestRecoveryGeneration,
      focusAddressBarNow,
      syncNavigationState,
      syncBrowserAnnotationViewportBridge: annotationViewportBridge.sync
    })

  const { handleDidStopLoading, handleFailLoad } = createBrowserPageWebviewLoadingHandlers({
    webview,
    browserTabId,
    faviconUrlRef,
    browserTabUrlRef,
    addressBarValueRef,
    addressBarInputRef,
    activeLoadFailureRef,
    lastKnownWebviewUrlRef,
    keepAddressBarFocusRef,
    recoveryNavigationValidationRef,
    onUpdatePageStateRef,
    onSetUrlRef,
    setAddressBarValue,
    focusAddressBarNow
  })

  const {
    handleDidStartNavigation,
    handleDidRedirectNavigation,
    handleFullDidNavigate,
    handleDidNavigateInPage,
    handleTitleUpdate,
    handleFaviconUpdate
  } = createBrowserPageWebviewNavigationHandlers({
    webview,
    browserTabId,
    browserTabUrl,
    invalidateBrowserAnnotationDocument: annotationViewportBridge.invalidateDocument,
    recoveryNavigationValidationRef,
    activeLoadFailureRef,
    lastKnownWebviewUrlRef,
    addressBarInputRef,
    onSetUrlRef,
    onUpdatePageStateRef,
    addBrowserHistoryEntryRef,
    faviconUrlRef,
    setAddressBarValue
  })

  const unsubscribeSystemResumed = subscribeBrowserSystemResume(guestRecovery.validateAfterResume)
  validateVisibleGuestRegistrationRef.current = guestRecovery.validateAfterResume
  retryGuestRecoveryRef.current = guestRecovery.retryRecovery
  const handleRenderProcessGone = (): void => {
    annotationViewportBridge.invalidateDocument()
    guestRecovery.recoverRenderer()
  }
  const handleDestroyed = (): void => {
    annotationViewportBridge.invalidateDocument()
    handleGuestDestroyed()
  }

  webview.addEventListener('did-attach', handleDidAttach)
  webview.addEventListener('dom-ready', handleDomReady)
  webview.addEventListener('render-process-gone', handleRenderProcessGone)
  webview.addEventListener('destroyed', handleDestroyed)
  webview.addEventListener('focus', dismissAddressBarSuggestions)
  webview.addEventListener('did-start-navigation', handleDidStartNavigation)
  webview.addEventListener('did-redirect-navigation', handleDidRedirectNavigation)
  webview.addEventListener('did-stop-loading', handleDidStopLoading)
  // Why: close find only on full 'did-navigate', not the shared handler, which also fires on SPA in-page hash/pushState changes.
  const handleFindCloseOnNavigate = (): void => {
    setFindOpen(false)
  }

  webview.addEventListener('did-navigate', handleFullDidNavigate)
  webview.addEventListener('did-navigate', handleFindCloseOnNavigate)
  webview.addEventListener('did-navigate-in-page', handleDidNavigateInPage)
  webview.addEventListener('page-title-updated', handleTitleUpdate)
  webview.addEventListener('page-favicon-updated', handleFaviconUpdate)
  webview.addEventListener('did-fail-load', handleFailLoad)
  webview.addEventListener('console-message', annotationViewportBridge.handleViewportMessage)

  if (needsInitialNavigation) {
    // Why: set src only after listeners attach so a fast localhost failure isn't missed.
    const initialUrl =
      normalizeBrowserNavigationUrl(initialBrowserUrlRef.current) ?? QUIRKY_BROWSER_BLANK_URL
    // Why: the page record only holds the tokenless address; the queued private one opens the page.
    const navigationUrl = takeKagiPrivateInitialNavigation(
      browserTabId,
      browserTabUrlRef.current,
      initialUrl
    )
    lastKnownWebviewUrlRef.current = initialUrl
    webview.src = navigationUrl
  } else if (isPaintableRef.current) {
    if (isBrowserPageRendererRecoveryPending(browserTabId)) {
      guestRecovery.recoverRenderer()
    } else {
      guestRecovery.validateAfterResume()
    }
  }

  return () => {
    discardKagiPrivateInitialNavigation(browserTabId)
    webview.removeEventListener('did-attach', handleDidAttach)
    webview.removeEventListener('dom-ready', handleDomReady)
    webview.removeEventListener('render-process-gone', handleRenderProcessGone)
    webview.removeEventListener('destroyed', handleDestroyed)
    webview.removeEventListener('focus', dismissAddressBarSuggestions)
    webview.removeEventListener('did-start-navigation', handleDidStartNavigation)
    webview.removeEventListener('did-redirect-navigation', handleDidRedirectNavigation)
    webview.removeEventListener('did-stop-loading', handleDidStopLoading)
    webview.removeEventListener('did-navigate', handleFullDidNavigate)
    webview.removeEventListener('did-navigate', handleFindCloseOnNavigate)
    webview.removeEventListener('did-navigate-in-page', handleDidNavigateInPage)
    webview.removeEventListener('page-title-updated', handleTitleUpdate)
    webview.removeEventListener('page-favicon-updated', handleFaviconUpdate)
    webview.removeEventListener('did-fail-load', handleFailLoad)
    webview.removeEventListener('console-message', annotationViewportBridge.handleViewportMessage)
    container.removeEventListener('dragover', onContainerDragOver)
    container.removeEventListener('drop', onContainerDrop)
    unsubscribeSystemResumed()
    guestRecovery.dispose()
    if (validateVisibleGuestRegistrationRef.current === guestRecovery.validateAfterResume) {
      validateVisibleGuestRegistrationRef.current = () => {}
    }
    if (retryGuestRecoveryRef.current === guestRecovery.retryRecovery) {
      retryGuestRecoveryRef.current = () => {}
    }

    if (webviewRef.current === webview) {
      webviewRef.current = null
    }

    // Why: park the viewport on chrome unmount (worktree switch) to keep the guest alive; destroy only on explicit close.
    moveFocusToRendererBeforeWebviewDetach(webview)
    parkBrowserPageViewport(browserTabId)
  }
}
