import { DOC_PREVIEW_PARTITION } from '../../../../../shared/doc-preview-scheme'
import { QUIRKY_BROWSER_PAGE_GUEST_WEB_PREFERENCES_ATTRIBUTE } from '../../../../../shared/browser-guest-web-preferences'
import type { BrowserGuestDocumentEvent } from '../../../../../shared/browser-guest-document-event'
import { bindGuestAnnotationDocument } from '../annotate/bind-guest-annotation-document'
import {
  moveFocusToRendererBeforeWebviewDetach,
  registerPersistentWebview,
  unregisterPersistentWebview,
  webviewRegistry
} from '@/components/browser-pane/host-guest/webview-registry'

export function attachDocPreviewWebview({
  previewId,
  container,
  url,
  ariaLabel,
  onLoadStarted,
  onLoadStopped,
  onLoadFailed,
  onNavigated,
  onTitleUpdated,
  onGuestDocumentEvent
}: {
  previewId: string
  container: HTMLDivElement
  url: string
  ariaLabel: string
  onLoadStarted: () => void
  onLoadStopped: () => void
  onLoadFailed: (event: Electron.DidFailLoadEvent) => void
  onNavigated: () => void
  onTitleUpdated: (event: Electron.PageTitleUpdatedEvent) => void
  onGuestDocumentEvent: (event: BrowserGuestDocumentEvent) => void
}): { webview: Electron.WebviewTag; detach: () => void; reload: () => void } {
  const webview = document.createElement('webview') as Electron.WebviewTag
  // Why no allowpopups: the guest's preload intercepts a trusted click on a link before Chromium
  // considers a popup at all, so target="_blank" needs no popup path and every one stays denied.
  webview.setAttribute('partition', DOC_PREVIEW_PARTITION)
  // Why opaque: Chromium paints its dark canvas for dark-scheme documents (JSON, text) only then.
  webview.setAttribute('webpreferences', QUIRKY_BROWSER_PAGE_GUEST_WEB_PREFERENCES_ATTRIBUTE)
  webview.setAttribute('aria-label', ariaLabel)
  webview.style.display = 'flex'
  webview.style.width = '100%'
  webview.style.height = '100%'
  webview.style.border = 'none'
  // Why not did-start-loading: it also fires for iframe loads, so lazy frames would re-cover the page.
  const onNavigationStarted = (event: Electron.DidStartNavigationEvent): void => {
    if (event.isMainFrame && !event.isInPlace) {
      onLoadStarted()
    }
  }
  webview.addEventListener('did-start-navigation', onNavigationStarted)
  webview.addEventListener('did-stop-loading', onLoadStopped)
  webview.addEventListener('did-fail-load', onLoadFailed)
  // Both: a link to a sibling document is a full navigation, a fragment link is an in-page one,
  // and only the pair together tracks what Back can actually return to.
  webview.addEventListener('did-navigate', onNavigated)
  webview.addEventListener('did-navigate-in-page', onNavigated)
  // Why the document names its own tab: a preview is a browser tab, and this is how every other
  // one is named. What the document cannot do is name it the grant it is served over.
  webview.addEventListener('page-title-updated', onTitleUpdated)
  const unbindAnnotationDocument = bindGuestAnnotationDocument(webview, onGuestDocumentEvent)
  // Register before append so a guest attached mid-drag cannot swallow the pointer stream.
  registerPersistentWebview(previewId, webview)
  container.appendChild(webview)
  webview.setAttribute('src', url)

  return {
    webview,
    detach: () => {
      webview.removeEventListener('did-start-navigation', onNavigationStarted)
      webview.removeEventListener('did-stop-loading', onLoadStopped)
      webview.removeEventListener('did-fail-load', onLoadFailed)
      webview.removeEventListener('did-navigate', onNavigated)
      webview.removeEventListener('did-navigate-in-page', onNavigated)
      webview.removeEventListener('page-title-updated', onTitleUpdated)
      unbindAnnotationDocument()
      moveFocusToRendererBeforeWebviewDetach(webview)
      webview.remove()
      if (webviewRegistry.get(previewId) === webview) {
        unregisterPersistentWebview(previewId)
      }
    },
    // Why: the protocol handler answers with no-store, so a reload re-reads the workspace disk.
    reload: () => {
      try {
        webview.reload()
      } catch {
        webview.setAttribute('src', url)
      }
    }
  }
}
