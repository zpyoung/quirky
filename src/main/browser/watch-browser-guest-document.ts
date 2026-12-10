import {
  isBrowserGuestViewportMessage,
  type BrowserGuestDocumentEvent
} from '../../shared/browser-guest-document-event'
import { redactKagiSessionToken } from '../../shared/browser-url'

// Scroll reports arrive per frame; a remote viewer needs only the newest per flush.
const VIEWPORT_FLUSH_MS = 33

export async function watchBrowserGuestDocument(
  guest: Electron.WebContents,
  emit: (event: BrowserGuestDocumentEvent) => void,
  signal: AbortSignal | undefined,
  isCurrentGuest: () => boolean
): Promise<void> {
  if (signal?.aborted) {
    return
  }
  if (guest.isDestroyed() || !isCurrentGuest()) {
    emit({ type: 'end' })
    return
  }

  const { promise, resolve, reject } = Promise.withResolvers<boolean>()
  let stopped = false
  let pendingViewport: string | null = null
  let viewportTimer: ReturnType<typeof setTimeout> | null = null
  const clearPendingViewport = (): void => {
    if (viewportTimer !== null) {
      clearTimeout(viewportTimer)
      viewportTimer = null
    }
    pendingViewport = null
  }
  const stop = (): void => {
    if (stopped) {
      return
    }
    stopped = true
    clearPendingViewport()
    signal?.removeEventListener('abort', onAbort)
    if (!guest.isDestroyed()) {
      guest.off('console-message', onConsoleMessage)
      guest.off('did-start-navigation', onStartNavigation)
      guest.off('did-navigate', onNavigate)
      guest.off('did-navigate-in-page', onNavigateInPage)
      guest.off('dom-ready', onDomReady)
      guest.off('did-stop-loading', onDomReady)
      guest.off('destroyed', onGuestEnd)
    }
  }
  const onGuestEnd = (): void => {
    stop()
    resolve(true)
  }
  const onAbort = (): void => {
    stop()
    resolve(false)
  }
  const relay = (event: BrowserGuestDocumentEvent): void => {
    if (stopped) {
      return
    }
    if (!isCurrentGuest()) {
      onGuestEnd()
      return
    }
    try {
      emit(event)
    } catch (error) {
      stop()
      reject(error)
    }
  }
  const flushViewport = (): void => {
    viewportTimer = null
    const message = pendingViewport
    pendingViewport = null
    if (message !== null) {
      relay({ type: 'viewport', message })
    }
  }
  // A page can print the prefix too; the viewer checks the bridge token.
  const onConsoleMessage = ({ message }: { message?: unknown }): void => {
    if (stopped || !isBrowserGuestViewportMessage(message)) {
      return
    }
    pendingViewport = message
    viewportTimer ??= setTimeout(flushViewport, VIEWPORT_FLUSH_MS)
  }
  const onStartNavigation = ({
    isSameDocument,
    isMainFrame
  }: Electron.WebContentsDidStartNavigationEventParams): void => {
    if (isMainFrame && !isSameDocument) {
      clearPendingViewport()
      relay({ type: 'documentStart' })
    }
  }
  const relayNavigation = (url: string): void =>
    relay({ type: 'navigated', url: redactKagiSessionToken(url) })
  const onNavigate = (_event: unknown, url: string): void => relayNavigation(url)
  const onNavigateInPage = (_event: unknown, url: string, isMainFrame: boolean): void => {
    if (isMainFrame) {
      relayNavigation(url)
    }
  }
  const onDomReady = (): void => {
    if (stopped) {
      return
    }
    guest.off('did-stop-loading', onDomReady)
    relay({ type: 'domReady' })
  }

  guest.on('console-message', onConsoleMessage)
  guest.on('did-start-navigation', onStartNavigation)
  guest.on('did-navigate', onNavigate)
  guest.on('did-navigate-in-page', onNavigateInPage)
  guest.on('dom-ready', onDomReady)
  guest.once('destroyed', onGuestEnd)
  signal?.addEventListener('abort', onAbort, { once: true })
  relayNavigation(guest.getURL())
  if (!stopped) {
    if (guest.isLoadingMainFrame()) {
      // The guest may already have emitted dom-ready before this subscription.
      guest.once('did-stop-loading', onDomReady)
    } else {
      onDomReady()
    }
  }

  if ((await promise) && !signal?.aborted) {
    emit({ type: 'end' })
  }
}
