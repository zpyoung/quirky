import type {
  BrowserGrabPayload,
  BrowserPageAnnotation
} from '../../../../../shared/browser-grab-types'
import type { BrowserAnnotationViewportBridgeMarker } from '../../../../../shared/browser-annotation-viewport-bridge'
import { browserAnnotationMatchesPageUrl } from './browser-annotation-page-url'
import {
  ipcBrowserGuestToolsTransport,
  type BrowserGuestToolsTransport
} from './browser-guest-tools-transport'

// Guest-rendered badges track scrolling without a renderer message per frame.
export function syncGuestAnnotationViewportBridge({
  toolTargetId,
  annotations,
  currentDocument,
  pendingPayload,
  surfaceActive,
  token,
  transport = ipcBrowserGuestToolsTransport
}: {
  toolTargetId: string
  annotations: BrowserPageAnnotation[]
  currentDocument?: { markerIds: readonly string[]; url: string }
  pendingPayload: BrowserGrabPayload | null
  surfaceActive: boolean
  token: string
  transport?: BrowserGuestToolsTransport
}): void {
  const markers: BrowserAnnotationViewportBridgeMarker[] = []
  if (surfaceActive && (!currentDocument || currentDocument.markerIds.length > 0)) {
    const eligibleIds = currentDocument ? new Set(currentDocument.markerIds) : null
    // Keep tray numbering even when earlier notes belong to retired documents.
    for (const [index, annotation] of annotations.entries()) {
      if (
        currentDocument &&
        (!eligibleIds?.has(annotation.id) ||
          !browserAnnotationMatchesPageUrl(
            annotation.payload.page.sanitizedUrl,
            currentDocument.url
          ))
      ) {
        continue
      }
      markers.push({
        id: annotation.id,
        index,
        isFixed: annotation.payload.target.isFixed === true,
        rectPage: annotation.payload.target.rectPage,
        rectViewport: annotation.payload.target.rectViewport
      })
    }
  }
  const emitViewport = surfaceActive && pendingPayload !== null
  void transport
    .setAnnotationViewportBridge({
      browserPageId: toolTargetId,
      emitViewport,
      enabled: emitViewport || markers.length > 0,
      markers,
      selectionId: emitViewport ? pendingPayload.page.capturedAt : undefined,
      token
    })
    .catch(() => {
      // The viewport bridge is visual-only; stale markers beat breaking the surface on a destroyed guest.
    })
}
