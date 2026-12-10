import { useCallback, useLayoutEffect, type MutableRefObject } from 'react'
import type { BrowserGuestDocumentEvent } from '../../../../../shared/browser-guest-document-event'
import { useBrowserPageMarkupCapture } from '@/components/browser-pane/annotate/use-browser-page-markup-capture'
import { useBrowserGuestAnnotateTools } from '@/components/browser-pane/annotate/use-browser-guest-annotate-tools'

// Re-minting changes the guest and grant, not the browser page that owns the notes.
export function useDocPreviewGuestTools({
  previewId,
  worktreeId,
  grantId,
  webviewRef,
  containerRef,
  toolsReady,
  isActive
}: {
  previewId: string
  worktreeId: string
  grantId: string | null
  webviewRef: MutableRefObject<Electron.WebviewTag | null>
  containerRef: MutableRefObject<HTMLDivElement | null>
  toolsReady: boolean
  isActive: boolean
}) {
  const markup = useBrowserPageMarkupCapture(webviewRef)
  const tools = useBrowserGuestAnnotateTools({
    browserPageId: previewId,
    // No tool target exists before the first grant commits; do not queue requests for a page without a document.
    toolTargetId: grantId === null ? '' : previewId,
    worktreeId,
    isActive: isActive && toolsReady,
    // Nothing has painted on a loading or failed preview, so there is no element to pick.
    toolsDisabled: !toolsReady,
    markupIsActive: markup.isActive,
    containerRef,
    guestSurfaceRef: webviewRef
  })
  const cancelMarkup = markup.cancel
  const onGuestDocumentEvent = tools.viewportBridge.handleGuestDocumentEvent
  useLayoutEffect(() => cancelMarkup, [cancelMarkup, grantId, isActive, toolsReady])
  const handleGuestDocumentEvent = useCallback(
    (event: BrowserGuestDocumentEvent): void => {
      if (event.type === 'documentStart') {
        cancelMarkup()
      }
      onGuestDocumentEvent(event)
    },
    [cancelMarkup, onGuestDocumentEvent]
  )
  return { ...tools, markup, handleGuestDocumentEvent }
}
