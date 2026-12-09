import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction
} from 'react'
import { createBrowserUuid } from '@/lib/browser-uuid'
import { useAppStore } from '@/store'
import type { BrowserGrabPayload } from '../../../../../shared/browser-grab-types'
import type { BrowserGuestDocumentEvent } from '../../../../../shared/browser-guest-document-event'
import {
  EMPTY_BROWSER_ANNOTATIONS,
  INITIAL_BROWSER_OVERLAY_VIEWPORT,
  type BrowserOverlayViewport
} from '../describe-page/browser-annotation-geometry'
import { syncGuestAnnotationViewportBridge } from './guest-annotation-viewport-bridge'
import { consumeBrowserAnnotationViewportMessage } from './browser-annotation-viewport-message'
import type { BrowserGuestToolsTransport } from './browser-guest-tools-transport'
import type { BrowserPageAnnotationSend } from './use-browser-page-annotation-send'

function createViewportBridgeToken(): string {
  return createBrowserUuid().replaceAll('-', '')
}

export type BrowserGuestAnnotationViewportBridge = {
  sync: () => void
  /** The guest replaced its document: stored boxes and the pending pick no longer describe it. */
  invalidateDocument: () => void
  handleViewportMessage: (event: { message?: string }) => void
  /** One entry point for the guest's document events, from a webview or relayed by the page's host. */
  handleGuestDocumentEvent: (event: BrowserGuestDocumentEvent) => void
}

export function useBrowserGuestAnnotationViewport({
  browserPageId,
  toolTargetId,
  transport,
  isActive,
  toolsDisabled,
  currentDocumentUrl,
  pendingAnnotationPayload,
  hasSelection,
  browserAnnotations,
  cancelPendingBrowserCapture,
  resetPalette,
  setBrowserOverlayViewport
}: {
  browserPageId: string
  toolTargetId: string
  transport: BrowserGuestToolsTransport
  isActive: boolean
  toolsDisabled: boolean
  currentDocumentUrl?: string
  pendingAnnotationPayload: BrowserGrabPayload | null
  hasSelection: boolean
  browserAnnotations: BrowserPageAnnotationSend['browserAnnotations']
  cancelPendingBrowserCapture: () => void
  resetPalette: () => void
  setBrowserOverlayViewport: Dispatch<SetStateAction<BrowserOverlayViewport>>
}): BrowserGuestAnnotationViewportBridge {
  const markerIds = useAppStore((s) =>
    currentDocumentUrl === undefined
      ? undefined
      : s.browserAnnotationMarkerIdsByPageId[browserPageId]
  )

  const [token] = useState(createViewportBridgeToken)
  const committedDocumentUrlRef = useRef(currentDocumentUrl)
  const routeRevision = useRef(0)
  const bridgeConfiguredRef = useRef(false)
  const bridgeStateRef = useRef({
    toolTargetId,
    transport,
    isActive,
    toolsDisabled,
    currentDocumentUrl,
    trackSelected: hasSelection,
    pendingAnnotationPayload
  })
  const clearDraft = useCallback((): void => {
    bridgeStateRef.current.pendingAnnotationPayload = null
    bridgeStateRef.current.trackSelected = false
    cancelPendingBrowserCapture()
    resetPalette()
    setBrowserOverlayViewport(INITIAL_BROWSER_OVERLAY_VIEWPORT)
  }, [cancelPendingBrowserCapture, resetPalette, setBrowserOverlayViewport])

  // Keep attachment callbacks stable while updating the state they read.
  useLayoutEffect(() => {
    const previous = bridgeStateRef.current
    const targetChanged = previous.toolTargetId !== toolTargetId || previous.transport !== transport
    bridgeStateRef.current = {
      toolTargetId,
      transport,
      isActive,
      toolsDisabled,
      currentDocumentUrl,
      trackSelected: hasSelection,
      pendingAnnotationPayload
    }
    if (targetChanged) {
      committedDocumentUrlRef.current = currentDocumentUrl
      if (currentDocumentUrl !== undefined && previous.toolTargetId) {
        useAppStore.getState().invalidateBrowserPageAnnotationGeometry(browserPageId)
      }
    }
    if (
      targetChanged ||
      (previous.isActive && !isActive) ||
      (!previous.toolsDisabled && toolsDisabled)
    ) {
      clearDraft()
    }
  }, [
    browserPageId,
    clearDraft,
    currentDocumentUrl,
    hasSelection,
    isActive,
    pendingAnnotationPayload,
    toolsDisabled,
    toolTargetId,
    transport
  ])

  // Attachment effects may hold this callback for the entire life of a guest.
  const sync = useCallback((): void => {
    const {
      toolTargetId,
      transport,
      isActive,
      currentDocumentUrl,
      pendingAnnotationPayload,
      trackSelected
    } = bridgeStateRef.current
    if (!toolTargetId) {
      return
    }
    const state = useAppStore.getState()
    const annotations = state.browserAnnotationsByPageId[browserPageId] ?? EMPTY_BROWSER_ANNOTATIONS
    const markerIds = state.browserAnnotationMarkerIdsByPageId[browserPageId]
    const hasMarkers =
      currentDocumentUrl === undefined ? annotations.length > 0 : !!markerIds?.length
    const shouldConfigure =
      isActive && (pendingAnnotationPayload !== null || trackSelected || hasMarkers)
    if (!shouldConfigure && !bridgeConfiguredRef.current) {
      return
    }
    bridgeConfiguredRef.current = shouldConfigure
    syncGuestAnnotationViewportBridge({
      toolTargetId,
      annotations,
      ...(currentDocumentUrl === undefined
        ? {}
        : {
            currentDocument: {
              markerIds: markerIds ?? [],
              url: currentDocumentUrl
            }
          }),
      pendingPayload: pendingAnnotationPayload,
      trackSelected,
      surfaceActive: isActive,
      token,
      transport
    })
  }, [browserPageId, token])

  useLayoutEffect(() => {
    return () => {
      if (bridgeConfiguredRef.current) {
        bridgeConfiguredRef.current = false
        syncGuestAnnotationViewportBridge({
          toolTargetId,
          annotations: EMPTY_BROWSER_ANNOTATIONS,
          pendingPayload: null,
          surfaceActive: false,
          token,
          transport
        })
      }
    }
  }, [token, toolTargetId, transport])

  const invalidateDocument = useCallback((): void => {
    routeRevision.current += 1
    if (bridgeStateRef.current.currentDocumentUrl !== undefined) {
      useAppStore.getState().invalidateBrowserPageAnnotationGeometry(browserPageId)
    }
    clearDraft()
    sync()
  }, [browserPageId, clearDraft, sync])

  const handleViewportMessage = useCallback(
    (event: { message?: string }): void => {
      if (
        bridgeStateRef.current.isActive &&
        (bridgeStateRef.current.pendingAnnotationPayload || bridgeStateRef.current.trackSelected)
      ) {
        consumeBrowserAnnotationViewportMessage(event, token, setBrowserOverlayViewport)
      }
    },
    [setBrowserOverlayViewport, token]
  )
  const handleGuestDocumentEvent = useCallback(
    (event: BrowserGuestDocumentEvent): void => {
      switch (event.type) {
        case 'viewport':
          handleViewportMessage(event)
          return
        case 'end':
        case 'documentStart':
          // A reload keeps its URL but not its elements, so this, not a URL change, retires the draft.
          committedDocumentUrlRef.current = undefined
          invalidateDocument()
          return
        case 'navigated': {
          // In-place route changes swap content, but fragment-only updates (scroll spies, anchors) keep the layout.
          const previous = committedDocumentUrlRef.current
          committedDocumentUrlRef.current = event.url
          if (previous !== undefined && previous.split('#', 1)[0] !== event.url.split('#', 1)[0]) {
            const active = bridgeStateRef.current
            const payload = active.pendingAnnotationPayload
            const selectionId = payload?.page.selectionId
            const query = active.transport.grabPickedElementPresent
            if (!selectionId || !query) {
              invalidateDocument()
              return
            }
            const revision = ++routeRevision.current
            const finish = (present: boolean | null): void => {
              const current = bridgeStateRef.current
              if (
                revision !== routeRevision.current ||
                current.pendingAnnotationPayload !== payload ||
                current.toolTargetId !== active.toolTargetId ||
                current.transport !== active.transport
              ) {
                return
              }
              if (!present) {
                invalidateDocument()
              } else {
                useAppStore.getState().invalidateBrowserPageAnnotationGeometry(browserPageId)
                sync()
              }
            }
            void query({ browserPageId: active.toolTargetId, selectionId }).then(finish, () =>
              finish(null)
            )
          }
          return
        }
        case 'domReady':
          // The badge script lives in the document, so every new document needs it again.
          sync()
      }
    },
    [browserPageId, handleViewportMessage, invalidateDocument, sync]
  )

  useEffect(() => {
    sync()
  }, [
    browserAnnotations,
    hasSelection,
    markerIds,
    currentDocumentUrl,
    isActive,
    pendingAnnotationPayload,
    sync,
    toolsDisabled,
    toolTargetId,
    transport
  ])

  return useMemo(
    () => ({ sync, invalidateDocument, handleViewportMessage, handleGuestDocumentEvent }),
    [sync, invalidateDocument, handleViewportMessage, handleGuestDocumentEvent]
  )
}
