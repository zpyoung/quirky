import { useCallback, useEffect, useLayoutEffect, type RefObject } from 'react'
import type { ClientHostedBrowserPagePaneProps } from '../describe-page/browser-page-types'
import { bindGuestAnnotationDocument } from './bind-guest-annotation-document'
import { MarkupOverlay } from './MarkupOverlay'
import { useBrowserPageMarkupCapture } from './use-browser-page-markup-capture'
import { useBrowserGuestAnnotateTools } from './use-browser-guest-annotate-tools'
import { BrowserGuestAnnotateOverlays } from './browser-guest-annotate-overlays'
import { BrowserGuestGrabBanner } from './browser-guest-grab-banner'

export function useClientHostedBrowserAnnotate({
  browserTab,
  workspaceId,
  worktreeId,
  runtimeEnvironmentId,
  placement,
  isActive,
  chromeShortcutScope,
  unavailable,
  showFailureOverlay,
  showNewTab,
  webviewRef,
  viewportRef
}: Omit<ClientHostedBrowserPagePaneProps, 'onUpdatePageState' | 'onSetUrl'> & {
  unavailable: boolean
  showFailureOverlay: boolean
  showNewTab: boolean
  webviewRef: RefObject<Electron.WebviewTag | null>
  viewportRef: RefObject<HTMLDivElement | null>
}) {
  const browserPageId = browserTab.id
  const currentUrl = browserTab.url
  const markup = useBrowserPageMarkupCapture(webviewRef)
  const hasGuest = placement !== null && !unavailable
  const toolsDisabled = !hasGuest || showFailureOverlay || showNewTab
  const disabled = !isActive || toolsDisabled
  const annotate = useBrowserGuestAnnotateTools({
    browserPageId,
    toolTargetId: hasGuest ? browserPageId : '',
    worktreeId,
    isActive,
    toolsDisabled,
    markupIsActive: markup.isActive,
    containerRef: viewportRef,
    guestSurfaceRef: webviewRef,
    currentDocumentUrl: currentUrl,
    shortcuts: { workspaceId, chromeShortcutScope }
  })
  const { handleGuestDocumentEvent } = annotate.viewportBridge
  const cancelMarkup = markup.cancel
  const bindGuest = useCallback(
    (webview: Electron.WebviewTag, url: string) => {
      // A retained guest may have navigated without this pane observing the document.
      handleGuestDocumentEvent({ type: 'documentStart' })
      handleGuestDocumentEvent({ type: 'navigated', url })
      return bindGuestAnnotationDocument(webview, (event) => {
        if (event.type === 'documentStart') {
          cancelMarkup()
        }
        handleGuestDocumentEvent(event)
      })
    },
    [cancelMarkup, handleGuestDocumentEvent]
  )
  const showOverlay = !disabled && markup.isActive && markup.baseImage !== null
  const browserHostClientId = placement?.browserHostClientId
  const browserHostGeneration = placement?.browserHostGeneration
  const pageHostGeneration = placement?.pageHostGeneration

  useLayoutEffect(() => {
    return cancelMarkup
  }, [
    browserPageId,
    runtimeEnvironmentId,
    browserHostClientId,
    browserHostGeneration,
    pageHostGeneration,
    disabled,
    cancelMarkup
  ])

  useEffect(() => {
    const webview = webviewRef.current
    if (!webview) {
      return
    }
    // Hide the retained native layer only after capture, so it cannot cover the drawing surface.
    webview.style.display = showFailureOverlay || unavailable || showOverlay ? 'none' : 'flex'
    return () => {
      webview.style.display = 'flex'
    }
  }, [
    webviewRef,
    browserPageId,
    runtimeEnvironmentId,
    browserHostClientId,
    browserHostGeneration,
    pageHostGeneration,
    showFailureOverlay,
    unavailable,
    showOverlay
  ])

  return {
    bindGuest,
    banner: <BrowserGuestGrabBanner tools={annotate} worktreeId={worktreeId} />,
    tools: {
      tools: annotate.elementTools,
      markup: {
        active: markup.isActive,
        disabled: disabled || annotate.grab.state !== 'idle',
        onToggle: () => (markup.isActive ? markup.cancel() : void markup.start()),
        canShowDiscoveryHint: isActive
      },
      notes: annotate.notes
    },
    overlays: (
      <>
        {showOverlay && markup.baseImage ? (
          <MarkupOverlay
            baseImage={markup.baseImage}
            busy={markup.state === 'composing'}
            onComplete={(input) => void markup.complete(input)}
            onCancel={markup.cancel}
          />
        ) : null}
        <BrowserGuestAnnotateOverlays
          grab={annotate.grab}
          annotationSend={annotate.annotationSend}
          grabAnnotations={annotate.grabAnnotations}
          containerRef={viewportRef}
          guestSurfaceRef={webviewRef}
          browserOverlayViewport={annotate.browserOverlayViewport}
          worktreeId={worktreeId}
          currentUrl={currentUrl}
        />
      </>
    )
  }
}
