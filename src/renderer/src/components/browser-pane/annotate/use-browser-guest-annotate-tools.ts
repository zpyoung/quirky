import { useCallback, useMemo, useState, type MutableRefObject, type RefObject } from 'react'
import { useShortcutLabel } from '@/hooks/useShortcutLabel'
import {
  useBrowserGuestAnnotationViewport,
  type BrowserGuestAnnotationViewportBridge
} from './use-browser-guest-annotation-viewport'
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
import { useGuestEscape } from '../host-guest/use-guest-escape'
import {
  useBrowserAnnotatePalette,
  type BrowserAnnotatePaletteController
} from './use-browser-annotate-palette'
import type { MarkupModeController } from './useMarkupMode'
import {
  ipcBrowserGuestToolsTransport,
  type BrowserGuestToolsTransport
} from './browser-guest-tools-transport'
import {
  INITIAL_BROWSER_OVERLAY_VIEWPORT,
  type BrowserOverlayViewport,
  type OverlayRectSource
} from '../describe-page/browser-annotation-geometry'
import type { BrowserChromeShortcutScope } from '../describe-page/browser-page-types'
import { browserChromeShortcutOwnsEvent } from '../describe-page/browser-overlay-shortcut-target'
import type {
  BrowserChromeElementTools,
  BrowserChromeNoteActions
} from '../assemble-chrome/browser-annotate-split-button'

export type BrowserGuestAnnotateTools = {
  grab: GrabModeHook
  palette?: BrowserAnnotatePaletteController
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
  markup,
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
  markup?: MarkupModeController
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
  const usesPalette = markup !== undefined && transport.scopedRequests === true
  const ownsKeys = useCallback(
    (event: KeyboardEvent): boolean =>
      isActive &&
      (shortcutWorkspaceId === undefined ||
        browserChromeShortcutOwnsEvent(chromeShortcutScope, event, shortcutWorkspaceId)),
    [chromeShortcutScope, isActive, shortcutWorkspaceId]
  )
  const grab = useGrabMode(toolTargetId, transport, ownsKeys, usesPalette)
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
  const palette = useBrowserAnnotatePalette({
    markup: usesPalette ? markup : undefined,
    grab,
    grabAnnotations,
    pageId: toolTargetId,
    available: isActive && !toolsDisabled && toolTargetId !== '',
    ownsKeys
  })
  const { select, reset: resetPalette } = palette
  useGuestEscape(
    toolTargetId,
    transport === ipcBrowserGuestToolsTransport && palette.activeTool !== null,
    palette.close
  )
  const startToolIntent = useCallback(
    (intent: 'copy' | 'annotate') => {
      if (usesPalette) {
        select(intent, true)
      } else {
        grabAnnotations.startGrabIntent(intent)
      }
    },
    [grabAnnotations.startGrabIntent, select, usesPalette]
  )
  const { browserAnnotations } = annotationSend
  const { pendingAnnotationPayload, cancelPendingBrowserCapture } = grabAnnotations
  const viewportBridge = useBrowserGuestAnnotationViewport({
    browserPageId,
    toolTargetId,
    transport,
    isActive,
    toolsDisabled,
    currentDocumentUrl,
    pendingAnnotationPayload,
    hasSelection: grab.selectedPayloads.length > 0,
    browserAnnotations,
    cancelPendingBrowserCapture,
    resetPalette,
    setBrowserOverlayViewport
  })

  const hasShortcuts = shortcuts !== undefined
  useBrowserGrabShortcuts({
    enabled: hasShortcuts && isActive && toolTargetId !== '',
    transport,
    browserTabId: toolTargetId,
    workspaceId: shortcutWorkspaceId ?? '',
    chromeShortcutScope,
    markupIsActive,
    toolsDisabled,
    startGrabIntent: startToolIntent,
    palette: usesPalette ? palette : undefined,
    handleSelectionKey: usesPalette ? grabAnnotations.handleSelectionKey : undefined,
    handleGrabActionShortcut: grabAnnotations.handleGrabActionShortcut,
    grabIsInteractive: !toolsDisabled && grab.state !== 'idle' && grab.state !== 'error'
  })

  const elementTools = useMemo<BrowserChromeElementTools>(
    () => ({
      activeIntent: grab.state !== 'idle' ? grabAnnotations.grabIntent : null,
      onStartIntent: startToolIntent,
      defaultIntent: usesPalette ? 'copy' : 'annotate',
      disabled: !isActive || !toolTargetId || toolsDisabled || (!usesPalette && markupIsActive),
      grabShortcutLabel: hasShortcuts ? grabElementShortcut : '',
      ...(hasShortcuts ? { annotateShortcutLabel: annotateElementShortcut } : {}),
      annotationCount: browserAnnotations.length
    }),
    [
      annotateElementShortcut,
      browserAnnotations.length,
      grab.state,
      grabAnnotations.grabIntent,
      startToolIntent,
      usesPalette,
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
    palette: usesPalette ? palette : undefined,
    annotationSend,
    grabAnnotations,
    browserOverlayViewport,
    viewportBridge,
    elementTools,
    notes
  }
}
