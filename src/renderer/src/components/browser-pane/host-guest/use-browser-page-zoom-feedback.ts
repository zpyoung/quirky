import { useCallback, useRef, useState, type RefObject } from 'react'
import { useAppStore } from '@/store'
import {
  browserPageZoomLevelToPercent,
  DEFAULT_BROWSER_PAGE_ZOOM_LEVEL,
  getExplicitBrowserPageZoomLevel,
  normalizeBrowserPageZoomLevel
} from './browser-page-zoom'
import type { BrowserPageFeedbackBadgeHandle } from '../assemble-chrome/browser-page-feedback-badge'
import type { BrowserPageViewportSize } from './use-browser-page-viewport-size-feedback'

export function useBrowserPageZoomFeedback(browserTabId: string): {
  paneZoomLevelRef: React.MutableRefObject<number>
  setBrowserZoomPercent: React.Dispatch<React.SetStateAction<number>>
  feedbackBadgeRef: RefObject<BrowserPageFeedbackBadgeHandle | null>
  showBrowserZoomFeedback: (level: number) => void
  showBrowserViewportSizeFeedback: (size: BrowserPageViewportSize) => void
  hideBrowserFeedback: () => void
  setBrowserDefaultZoomLevel: (level: number) => void
} {
  const browserDefaultZoomLevel = useAppStore(
    (state) => state.browserDefaultZoomLevel ?? DEFAULT_BROWSER_PAGE_ZOOM_LEVEL
  )
  const setBrowserDefaultZoomLevel = useAppStore((state) => state.setBrowserDefaultZoomLevel)
  const normalizedBrowserDefaultZoomLevel = normalizeBrowserPageZoomLevel(browserDefaultZoomLevel)
  // Why: the level THIS pane should hold. Seeded from the configured default ("applied to newly
  // opened browser tabs") and moved only by zooming this pane, so a reload can't broadcast another
  // tab's zoom through the shared setting. Why the module-level lookup: the guest webview outlives
  // this component (worktree switch, Settings visit), so re-seeding on remount would let a later
  // Settings change retroactively hijack a tab the user already zoomed.
  const paneZoomLevelRef = useRef<number>(undefined!)
  paneZoomLevelRef.current ??=
    getExplicitBrowserPageZoomLevel(browserTabId) ?? normalizedBrowserDefaultZoomLevel
  const [, setBrowserZoomPercent] = useState(
    browserPageZoomLevelToPercent(normalizedBrowserDefaultZoomLevel)
  )
  // Why one badge: zoom and resize share the corner, so the latest change wins instead of stacking.
  const feedbackBadgeRef = useRef<BrowserPageFeedbackBadgeHandle>(null)
  const showBrowserZoomFeedback = useCallback((level: number): void => {
    setBrowserZoomPercent(browserPageZoomLevelToPercent(level))
    feedbackBadgeRef.current?.flash(`${browserPageZoomLevelToPercent(level)}%`)
  }, [])
  const showBrowserViewportSizeFeedback = useCallback((size: BrowserPageViewportSize): void => {
    feedbackBadgeRef.current?.flash(`${size.width} × ${size.height}`)
  }, [])
  const hideBrowserFeedback = useCallback((): void => {
    feedbackBadgeRef.current?.hide()
  }, [])

  return {
    paneZoomLevelRef,
    setBrowserZoomPercent,
    feedbackBadgeRef,
    showBrowserZoomFeedback,
    showBrowserViewportSizeFeedback,
    hideBrowserFeedback,
    setBrowserDefaultZoomLevel
  }
}
