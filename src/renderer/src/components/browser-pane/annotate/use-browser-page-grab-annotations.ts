import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import { translate } from '@/i18n/i18n'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useAppStore } from '@/store'
import {
  isBrowserAnnotationPageFull,
  type BrowserAnnotationIntent,
  GRAB_BUDGET,
  type BrowserGrabActionShortcutArgs,
  type BrowserGrabPayload
} from '../../../../../shared/browser-grab-types'
import { formatGrabPayloadAsText } from './GrabConfirmationSheet'
import { browserAnnotationLimitMessage } from './browser-annotation-limit-message'
import {
  createBrowserAnnotationId,
  createBrowserAnnotationPayload,
  DEFAULT_BROWSER_ANNOTATION_PRIORITY,
  forgetBrowserOverlayTarget,
  mapGuestRectToContainer
} from '../describe-page/browser-annotation-geometry'
import { useBrowserPageAnnotationViewportTracking } from './use-browser-page-annotation-viewport-tracking'
import { runBrowserGrabActionShortcut } from './browser-page-grab-action'
import { useBrowserSelectionActions } from './use-browser-selection-actions'
import { browserElementSelectionKey } from './browser-element-selection'
import type {
  BrowserPageGrabAnnotationsOptions,
  BrowserPageGrabToastState,
  GrabIntent
} from '../describe-page/browser-page-types'

const copiedGrabToastMessage = (): string =>
  translate(
    'auto.components.browser.pane.annotate.use.browser.page.grab.annotations.0c7b9b2b7a',
    'Copied'
  )
const annotationAddedGrabToastMessage = (): string =>
  translate(
    'auto.components.browser.pane.annotate.use.browser.page.grab.annotations.1f5cb19034',
    'Annotation added'
  )

export type BrowserPageGrabAnnotations = {
  grabIntent: GrabIntent
  startGrabIntent: (nextIntent: GrabIntent) => void
  pendingAnnotationPayload: BrowserGrabPayload | null
  grabToast: BrowserPageGrabToastState | null
  setGrabToast: Dispatch<SetStateAction<BrowserPageGrabToastState | null>>
  grabToastTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | undefined>
  dismissGrabToast: () => void
  handleGrabCopy: () => void
  handleGrabCopyScreenshot: () => void
  grabMenuActionTakenRef: MutableRefObject<boolean>
  handleAddBrowserAnnotation: (
    comment: string,
    intent: BrowserAnnotationIntent,
    imagePaths?: string[]
  ) => void
  handleCancelPendingBrowserAnnotation: () => void
  cancelPendingBrowserCapture: () => void
  handleGrabActionShortcut: (key: 'c' | 's') => void
  handleSelectionKey: (key: BrowserGrabActionShortcutArgs['key'] | 'copy') => boolean
  openSelectionAnnotation: () => void
  removeSelectedElement: (index: number) => void
  clearSelectedElements: () => void
  drafts: Map<string, string>
}

export function useBrowserPageGrabAnnotations({
  browserTabId,
  toolTargetId = browserTabId,
  isActive,
  grab,
  containerRef,
  trackingContainer,
  trackingScroller,
  guestSurfaceRef,
  setBrowserOverlayViewport,
  browserAnnotationsLength
}: BrowserPageGrabAnnotationsOptions): BrowserPageGrabAnnotations {
  const mountedRef = useMountedRef()
  const toolTargetIdRef = useRef(toolTargetId)
  const grabToastTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [grabIntent, setGrabIntent] = useState<GrabIntent>('copy')
  const grabIntentRef = useRef(grabIntent)
  const [pendingAnnotationPayload, setPendingAnnotationPayload] =
    useState<BrowserGrabPayload | null>(null)
  const pendingAnnotationPayloadRef = useRef<BrowserGrabPayload | null>(null)
  const drafts = useRef(new Map<string, string>())
  // Inline toast near the grabbed element (below, or above near the viewport bottom) so it doesn't occlude the selection.
  const [grabToast, setGrabToast] = useState<BrowserPageGrabToastState | null>(null)
  const grabRef = useRef(grab)
  const grabPayloadRef = useRef(grab.payload)
  const browserAnnotationsLengthRef = useRef(browserAnnotationsLength)

  useLayoutEffect(() => {
    browserAnnotationsLengthRef.current = browserAnnotationsLength
    toolTargetIdRef.current = toolTargetId
    grabIntentRef.current = grabIntent
    pendingAnnotationPayloadRef.current = pendingAnnotationPayload
    grabRef.current = grab
    grabPayloadRef.current = grab.payload
  }, [browserAnnotationsLength, grab, grabIntent, pendingAnnotationPayload, toolTargetId])

  useLayoutEffect(() => {
    if ((grab.state === 'idle' || grab.state === 'error') && pendingAnnotationPayload !== null) {
      pendingAnnotationPayloadRef.current = null
      setPendingAnnotationPayload(null)
    }
  }, [grab.state, pendingAnnotationPayload])
  // Why: Radix fires onOpenChange(false) before onSelect, so this flag lets onOpenChange skip the rearm that would clear the payload first.
  const grabMenuActionTakenRef = useRef(false)
  const recordFeatureInteraction = useAppStore((s) => s.recordFeatureInteraction)
  const addBrowserPageAnnotation = useAppStore((s) => s.addBrowserPageAnnotation)

  useEffect(() => () => clearTimeout(grabToastTimerRef.current), [])

  const dismissGrabToast = useCallback(() => {
    clearTimeout(grabToastTimerRef.current)
    setGrabToast(null)
    // Why: only rearm while 'confirming'; if a C/S shortcut already rearmed (state 'armed'), skip to avoid a double-rearm race.
    if (
      grabRef.current.state === 'confirming' &&
      !(grabIntentRef.current === 'annotate' && pendingAnnotationPayloadRef.current)
    ) {
      grabRef.current.rearm()
    }
  }, [])

  const showGrabToast = useCallback(
    (message: string, type: 'success' | 'error', payload?: BrowserGrabPayload | null) => {
      if (!mountedRef.current) {
        return
      }
      let x = 0
      let y = 0
      let below = true
      const containerRect = containerRef.current?.getBoundingClientRect()
      if (payload) {
        const rect = mapGuestRectToContainer(
          payload.target.rectViewport,
          containerRect,
          guestSurfaceRef.current?.getBoundingClientRect(),
          payload.page.viewportWidth
        )
        x = rect.x + rect.width / 2
        const elementBottom = rect.y + rect.height
        const elementTop = rect.y
        const containerHeight = containerRect?.height ?? 0
        // Show below the element unless it's too close to the bottom edge
        below = elementBottom + 52 < containerHeight
        y = below ? elementBottom : elementTop
      } else if (containerRect) {
        x = containerRect.width / 2
        y = containerRect.height / 2
      }
      clearTimeout(grabToastTimerRef.current)
      setGrabToast({ message, type, x, y, below, payload: payload ?? null })
      grabToastTimerRef.current = setTimeout(() => dismissGrabToast(), 2000)
    },
    [containerRef, dismissGrabToast, guestSurfaceRef, mountedRef]
  )

  const setPending = useCallback(
    (payload: BrowserGrabPayload | null) => {
      pendingAnnotationPayloadRef.current = payload
      setPendingAnnotationPayload(payload)
      setBrowserOverlayViewport(forgetBrowserOverlayTarget)
    },
    [setBrowserOverlayViewport]
  )
  const selection = useBrowserSelectionActions({
    grab,
    grabPayloadRef,
    pageId: toolTargetId,
    intent: grabIntent,
    pending: pendingAnnotationPayload,
    setPending,
    showToast: showGrabToast
  })
  const openSelectionAnnotation = useCallback(() => {
    const payload = grab.selectedPayloads.at(-1)
    if (!payload) {
      return
    }
    if (isBrowserAnnotationPageFull(browserAnnotationsLengthRef.current)) {
      showGrabToast(browserAnnotationLimitMessage(), 'error', payload)
      return
    }
    setPending(payload)
  }, [grab.selectedPayloads, setPending, showGrabToast])
  const handleSelectionKey = useCallback(
    (key: BrowserGrabActionShortcutArgs['key'] | 'copy') => {
      if (key === 'copy' || key === 'cut') {
        return selection.copy(key === 'cut')
      }
      if (key === 'up' || key === 'down' || key === 'left' || key === 'right') {
        return selection.navigate(key)
      }
      return false
    },
    [selection.copy, selection.navigate]
  )

  // The picker supports clipboard copying and independently dismissible annotation drafts.
  useEffect(() => {
    if (grab.state !== 'confirming' || !grab.payload || grabPayloadRef.current !== grab.payload) {
      return
    }
    if (grabIntent === 'annotate') {
      // The store refuses notes past the cap, so say so before the user writes one.
      if (isBrowserAnnotationPageFull(browserAnnotationsLengthRef.current)) {
        showGrabToast(browserAnnotationLimitMessage(), 'error', grab.payload)
        return
      }
      // Loading may cancel the selection before React accepts this pending snapshot.
      setPendingAnnotationPayload(() =>
        grabPayloadRef.current === grab.payload ? grab.payload : null
      )
      // The live box measured for the previous selection must not place this one's card.
      setBrowserOverlayViewport(forgetBrowserOverlayTarget)
      return
    }
    if (!grab.contextMenu) {
      const text = formatGrabPayloadAsText(grab.payload)
      const token = grab.getOperationToken()
      void window.api.ui.writeClipboardText(text).then(
        () => {
          if (grab.isCurrentOperationToken(token)) {
            recordFeatureInteraction('browser-grab')
            showGrabToast(copiedGrabToastMessage(), 'success', grab.payload)
          }
        },
        () => {
          if (grab.isCurrentOperationToken(token)) {
            showGrabToast(
              translate('browser.annotateSelection.copyFailed', 'Could not copy selection'),
              'error',
              grab.payload
            )
          }
        }
      )
    }
  }, [
    grab.state,
    grab.getOperationToken,
    grab.isCurrentOperationToken,
    grab.payload,
    grab.contextMenu,
    grabIntent,
    recordFeatureInteraction,
    setBrowserOverlayViewport,
    showGrabToast
  ])

  useBrowserPageAnnotationViewportTracking({
    isActive,
    pendingAnnotation: pendingAnnotationPayload,
    annotationCount: browserAnnotationsLength,
    container: trackingContainer ?? containerRef.current,
    scroller:
      trackingScroller ??
      containerRef.current?.querySelector<HTMLDivElement>('[data-browser-page-scroller]') ??
      null,
    setBrowserOverlayViewport
  })

  const startGrabIntent = useCallback(
    (nextIntent: GrabIntent): void => {
      recordFeatureInteraction('browser-grab')
      if (nextIntent === 'annotate') {
        recordFeatureInteraction('browser-annotations')
      }
      const current = grabRef.current
      const sameIntent = grabIntentRef.current === nextIntent
      grabIntentRef.current = nextIntent
      setGrabIntent(nextIntent)
      if (sameIntent || nextIntent === 'copy') {
        pendingAnnotationPayloadRef.current = null
        setPendingAnnotationPayload(null)
        clearTimeout(grabToastTimerRef.current)
        setGrabToast(null)
      }
      if (sameIntent || current.state === 'idle' || current.state === 'error') {
        current.toggle()
      } else if (current.state === 'confirming') {
        current.rearm()
      }
    },
    [recordFeatureInteraction]
  )

  // C / S copy the hovered element without clicking: extract via IPC while armed/awaiting, else use the captured payload.
  const handleGrabActionShortcut = useCallback(
    (key: 'c' | 's'): void => {
      if (key === 'c' && grabRef.current.selectedPayloads.length > 0 && selection.copy()) {
        return
      }
      runBrowserGrabActionShortcut({
        key,
        grabIntent: grabIntentRef.current,
        grab: grabRef.current,
        grabPayloadRef,
        toolTargetIdRef,
        recordFeatureInteraction,
        showGrabToast
      })
    },
    [recordFeatureInteraction, selection.copy, showGrabToast]
  )

  const handleGrabCopy = useCallback(() => {
    grabMenuActionTakenRef.current = true
    handleGrabActionShortcut('c')
  }, [handleGrabActionShortcut])

  const handleGrabCopyScreenshot = useCallback(() => {
    grabMenuActionTakenRef.current = true
    handleGrabActionShortcut('s')
  }, [handleGrabActionShortcut])

  const handleAddBrowserAnnotation = useCallback(
    (comment: string, intent: BrowserAnnotationIntent, imagePaths: string[] = []): void => {
      const payload = pendingAnnotationPayloadRef.current
      if (!payload) {
        return
      }
      const key = browserElementSelectionKey(payload)
      const peers = grab.selectedPayloads
        .filter((item) => browserElementSelectionKey(item) !== key)
        .slice(0, GRAB_BUDGET.maxSelectedElements - 1)
      drafts.current.delete(key)
      addBrowserPageAnnotation({
        id: createBrowserAnnotationId(),
        browserPageId: browserTabId,
        comment,
        intent,
        priority: DEFAULT_BROWSER_ANNOTATION_PRIORITY,
        createdAt: new Date().toISOString(),
        payload: createBrowserAnnotationPayload(payload),
        ...(peers.length > 0
          ? { additionalPayloads: peers.map(createBrowserAnnotationPayload) }
          : {}),
        ...(imagePaths.length > 0 ? { imagePaths } : {})
      })
      recordFeatureInteraction('browser-annotations')
      pendingAnnotationPayloadRef.current = null
      setPendingAnnotationPayload(null)
      grab.updateSelectedPayloads(() => [])
      showGrabToast(annotationAddedGrabToastMessage(), 'success', payload)
      if (grab.state === 'confirming') {
        grab.rearm()
      }
    },
    [addBrowserPageAnnotation, browserTabId, grab, recordFeatureInteraction, showGrabToast]
  )

  const handleCancelPendingBrowserAnnotation = useCallback((): void => {
    pendingAnnotationPayloadRef.current = null
    setPendingAnnotationPayload(null)
    if (grabIntent === 'annotate' && grab.state === 'confirming') {
      grab.rearm()
    }
  }, [grab, grabIntent])

  const cancelPendingBrowserCapture = useCallback((): void => {
    grabRef.current.cancel()
    drafts.current.clear()
    pendingAnnotationPayloadRef.current = null
    grabPayloadRef.current = null
    setPendingAnnotationPayload(null)
    clearTimeout(grabToastTimerRef.current)
    setGrabToast(null)
  }, [])

  return {
    grabIntent,
    startGrabIntent,
    pendingAnnotationPayload,
    grabToast,
    setGrabToast,
    grabToastTimerRef,
    dismissGrabToast,
    handleGrabCopy,
    handleGrabCopyScreenshot,
    grabMenuActionTakenRef,
    handleAddBrowserAnnotation,
    handleCancelPendingBrowserAnnotation,
    cancelPendingBrowserCapture,
    handleGrabActionShortcut,
    handleSelectionKey,
    openSelectionAnnotation,
    removeSelectedElement: selection.remove,
    clearSelectedElements: selection.clear,
    drafts: drafts.current
  }
}
