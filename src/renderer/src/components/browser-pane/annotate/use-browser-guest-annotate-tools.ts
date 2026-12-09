import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject
} from 'react'
import { createBrowserUuid } from '@/lib/browser-uuid'
import { useShortcutLabel } from '@/hooks/useShortcutLabel'
import { useAppStore } from '@/store'
import { syncGuestAnnotationViewportBridge } from './guest-annotation-viewport-bridge'
import { consumeBrowserAnnotationViewportMessage } from './browser-annotation-viewport-message'
import {
  useBrowserPageAnnotationSend,
  type BrowserPageAnnotationSend
} from './use-browser-page-annotation-send'
import {
  useBrowserPageGrabAnnotations,
  type BrowserPageGrabAnnotations
} from './use-browser-page-grab-annotations'
import { useGrabMode, type GrabModeHook } from './useGrabMode'
import { useBrowserGrabShortcuts } from './use-browser-grab-shortcuts'
import {
  ipcBrowserGuestToolsTransport,
  type BrowserGuestToolsTransport
} from './browser-guest-tools-transport'
import {
  EMPTY_BROWSER_ANNOTATIONS,
  INITIAL_BROWSER_OVERLAY_VIEWPORT,
  type BrowserOverlayViewport,
  type OverlayRectSource
} from '../describe-page/browser-annotation-geometry'
import type { BrowserGuestDocumentEvent } from '../../../../../shared/browser-guest-document-event'
import type { BrowserChromeShortcutScope } from '../describe-page/browser-page-types'
import { browserChromeShortcutOwnsEvent } from '../describe-page/browser-overlay-shortcut-target'
import type {
  BrowserChromeElementTools,
  BrowserChromeNoteActions
} from '../assemble-chrome/browser-annotate-split-button'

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

export type BrowserGuestAnnotateTools = {
  grab: GrabModeHook
  annotationSend: BrowserPageAnnotationSend
  grabAnnotations: BrowserPageGrabAnnotations
  browserOverlayViewport: BrowserOverlayViewport
  viewportBridge: BrowserGuestAnnotationViewportBridge
  elementTools: BrowserChromeElementTools
  notes: BrowserChromeNoteActions
}

export function useBrowserGuestAnnotateTools({
  browserPageId,
  toolTargetId = browserPageId,
  worktreeId,
  isActive,
  toolsDisabled = false,
  markupIsActive,
  containerRef,
  guestSurfaceRef,
  trackingContainer,
  trackingScroller,
  currentDocumentUrl,
  transport = ipcBrowserGuestToolsTransport,
  shortcuts
}: {
  /** Scopes stored notes. Stable for the life of the surface. */
  browserPageId: string
  /** Empty while no guest exists, so no request queues for a page without a document. */
  toolTargetId?: string
  worktreeId: string
  isActive: boolean
  toolsDisabled?: boolean
  markupIsActive: boolean
  containerRef: MutableRefObject<HTMLDivElement | null>
  guestSurfaceRef: RefObject<OverlayRectSource | null>
  trackingContainer?: HTMLDivElement | null
  trackingScroller?: HTMLDivElement | null
  /** Browsing pages show only the badges captured on the committed document; previews show every note. */
  currentDocumentUrl?: string
  transport?: BrowserGuestToolsTransport
  /** Wires the grab/annotate chords and C/S picks; doc previews leave the chords to the editor. */
  shortcuts?: { workspaceId: string; chromeShortcutScope: BrowserChromeShortcutScope }
}): BrowserGuestAnnotateTools {
  const [browserOverlayViewport, setBrowserOverlayViewport] = useState<BrowserOverlayViewport>(
    INITIAL_BROWSER_OVERLAY_VIEWPORT
  )
  const grabElementShortcut = useShortcutLabel('browser.grabElement')
  const annotateElementShortcut = useShortcutLabel('browser.annotateElement')
  const shortcutWorkspaceId = shortcuts?.workspaceId
  const chromeShortcutScope = shortcuts?.chromeShortcutScope ?? 'inactive'
  const ownsEscape = useCallback(
    (event: KeyboardEvent): boolean =>
      isActive &&
      (shortcutWorkspaceId === undefined ||
        browserChromeShortcutOwnsEvent(chromeShortcutScope, event, shortcutWorkspaceId)),
    [chromeShortcutScope, isActive, shortcutWorkspaceId]
  )
  const grab = useGrabMode(toolTargetId, transport, ownsEscape)
  const annotationSend = useBrowserPageAnnotationSend({ browserTabId: browserPageId, worktreeId })
  const grabAnnotations = useBrowserPageGrabAnnotations({
    browserTabId: browserPageId,
    toolTargetId,
    isActive,
    grab,
    containerRef,
    trackingContainer,
    trackingScroller,
    guestSurfaceRef,
    setBrowserOverlayViewport,
    browserAnnotationsLength: annotationSend.browserAnnotations.length
  })
  const { browserAnnotations } = annotationSend
  const { pendingAnnotationPayload, cancelPendingBrowserCapture } = grabAnnotations
  const markerIds = useAppStore((s) =>
    currentDocumentUrl === undefined
      ? undefined
      : s.browserAnnotationMarkerIdsByPageId[browserPageId]
  )

  const [token] = useState(createViewportBridgeToken)
  const committedDocumentUrlRef = useRef(currentDocumentUrl)
  const bridgeConfiguredRef = useRef(false)
  const bridgeStateRef = useRef({
    toolTargetId,
    transport,
    isActive,
    toolsDisabled,
    currentDocumentUrl,
    pendingAnnotationPayload
  })
  const clearDraft = useCallback((): void => {
    bridgeStateRef.current.pendingAnnotationPayload = null
    cancelPendingBrowserCapture()
    setBrowserOverlayViewport(INITIAL_BROWSER_OVERLAY_VIEWPORT)
  }, [cancelPendingBrowserCapture])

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
      pendingAnnotationPayload
    }
    if (targetChanged) {
      committedDocumentUrlRef.current = currentDocumentUrl
      if (currentDocumentUrl !== undefined && previous.toolTargetId) {
        useAppStore.getState().invalidateBrowserPageAnnotationGeometry(browserPageId)
      }
    }
    if (targetChanged || (!previous.toolsDisabled && toolsDisabled)) {
      clearDraft()
    }
  }, [
    browserPageId,
    clearDraft,
    currentDocumentUrl,
    isActive,
    pendingAnnotationPayload,
    toolsDisabled,
    toolTargetId,
    transport
  ])

  // Attachment effects may hold this callback for the entire life of a guest.
  const sync = useCallback((): void => {
    const { toolTargetId, transport, isActive, currentDocumentUrl, pendingAnnotationPayload } =
      bridgeStateRef.current
    if (!toolTargetId) {
      return
    }
    const state = useAppStore.getState()
    const annotations = state.browserAnnotationsByPageId[browserPageId] ?? EMPTY_BROWSER_ANNOTATIONS
    const markerIds = state.browserAnnotationMarkerIdsByPageId[browserPageId]
    const hasMarkers =
      currentDocumentUrl === undefined ? annotations.length > 0 : !!markerIds?.length
    const shouldConfigure = isActive && (pendingAnnotationPayload !== null || hasMarkers)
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
    if (bridgeStateRef.current.currentDocumentUrl !== undefined) {
      useAppStore.getState().invalidateBrowserPageAnnotationGeometry(browserPageId)
    }
    clearDraft()
    sync()
  }, [browserPageId, clearDraft, sync])

  const handleViewportMessage = useCallback(
    (event: { message?: string }): void => {
      if (bridgeStateRef.current.isActive && bridgeStateRef.current.pendingAnnotationPayload) {
        consumeBrowserAnnotationViewportMessage(event, token, setBrowserOverlayViewport)
      }
    },
    [token]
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
            invalidateDocument()
          }
          return
        }
        case 'domReady':
          // The badge script lives in the document, so every new document needs it again.
          sync()
      }
    },
    [handleViewportMessage, invalidateDocument, sync]
  )

  useEffect(() => {
    sync()
  }, [
    browserAnnotations,
    markerIds,
    currentDocumentUrl,
    isActive,
    pendingAnnotationPayload,
    sync,
    toolsDisabled,
    toolTargetId,
    transport
  ])

  const hasShortcuts = shortcuts !== undefined
  useBrowserGrabShortcuts({
    enabled: hasShortcuts && isActive && toolTargetId !== '',
    transport,
    browserTabId: toolTargetId,
    workspaceId: shortcutWorkspaceId ?? '',
    chromeShortcutScope,
    markupIsActive,
    toolsDisabled,
    startGrabIntent: grabAnnotations.startGrabIntent,
    handleGrabActionShortcut: grabAnnotations.handleGrabActionShortcut,
    grabIsInteractive: !toolsDisabled && grab.state !== 'idle' && grab.state !== 'error'
  })

  const viewportBridge = useMemo<BrowserGuestAnnotationViewportBridge>(
    () => ({
      sync,
      invalidateDocument,
      handleViewportMessage,
      handleGuestDocumentEvent
    }),
    [handleGuestDocumentEvent, handleViewportMessage, invalidateDocument, sync]
  )

  const elementTools = useMemo<BrowserChromeElementTools>(
    () => ({
      activeIntent: grab.state !== 'idle' ? grabAnnotations.grabIntent : null,
      onStartIntent: grabAnnotations.startGrabIntent,
      disabled: !isActive || !toolTargetId || toolsDisabled || markupIsActive,
      grabShortcutLabel: hasShortcuts ? grabElementShortcut : '',
      ...(hasShortcuts ? { annotateShortcutLabel: annotateElementShortcut } : {}),
      annotationCount: browserAnnotations.length
    }),
    [
      annotateElementShortcut,
      browserAnnotations.length,
      grab.state,
      grabAnnotations.grabIntent,
      grabAnnotations.startGrabIntent,
      grabElementShortcut,
      hasShortcuts,
      isActive,
      markupIsActive,
      toolTargetId,
      toolsDisabled
    ]
  )

  const notes = useMemo<BrowserChromeNoteActions>(
    () => ({
      onCopyAll: annotationSend.handleCopyBrowserAnnotations,
      onClear: annotationSend.handleClearBrowserAnnotations
    }),
    [annotationSend.handleClearBrowserAnnotations, annotationSend.handleCopyBrowserAnnotations]
  )

  return {
    grab,
    annotationSend,
    grabAnnotations,
    browserOverlayViewport,
    viewportBridge,
    elementTools,
    notes
  }
}
