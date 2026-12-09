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
const screenshottedGrabToastMessage = (): string =>
  translate(
    'auto.components.browser.pane.annotate.use.browser.page.grab.annotations.c937229f19',
    'Screenshotted'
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
    if (grab.state !== 'confirming' && pendingAnnotationPayload !== null) {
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
      void window.api.ui.writeClipboardText(text)
      recordFeatureInteraction('browser-grab')
      showGrabToast(copiedGrabToastMessage(), 'success', grab.payload)
    }
  }, [
    grab.state,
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
    [recordFeatureInteraction, showGrabToast]
  )

  const handleGrabCopy = useCallback(() => {
    grabMenuActionTakenRef.current = true
    const payload = grabPayloadRef.current
    if (!payload) {
      return
    }
    const text = formatGrabPayloadAsText(payload)
    void window.api.ui.writeClipboardText(text)
    recordFeatureInteraction('browser-grab')
    showGrabToast(copiedGrabToastMessage(), 'success', payload)
    grab.rearm()
  }, [grab, recordFeatureInteraction, showGrabToast])

  const handleGrabCopyScreenshot = useCallback(() => {
    grabMenuActionTakenRef.current = true
    const payload = grabPayloadRef.current
    if (!payload) {
      return
    }
    const dataUrl = payload.screenshot?.dataUrl
    if (!dataUrl?.startsWith('data:image/png;base64,')) {
      return
    }
    void window.api.ui.writeClipboardImage(dataUrl)
    recordFeatureInteraction('browser-grab')
    showGrabToast(screenshottedGrabToastMessage(), 'success', payload)
    grab.rearm()
  }, [grab, recordFeatureInteraction, showGrabToast])

  const handleAddBrowserAnnotation = useCallback(
    (comment: string, intent: BrowserAnnotationIntent, imagePaths: string[] = []): void => {
      const payload = pendingAnnotationPayloadRef.current
      if (!payload) {
        return
      }
      addBrowserPageAnnotation({
        id: createBrowserAnnotationId(),
        browserPageId: browserTabId,
        comment,
        intent,
        priority: DEFAULT_BROWSER_ANNOTATION_PRIORITY,
        createdAt: new Date().toISOString(),
        payload: createBrowserAnnotationPayload(payload),
        ...(imagePaths.length > 0 ? { imagePaths } : {})
      })
      recordFeatureInteraction('browser-annotations')
      pendingAnnotationPayloadRef.current = null
      setPendingAnnotationPayload(null)
      showGrabToast(annotationAddedGrabToastMessage(), 'success', payload)
      grab.rearm()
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
    handleGrabActionShortcut
  }
}
