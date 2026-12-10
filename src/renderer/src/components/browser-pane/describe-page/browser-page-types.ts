import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react'
import type {
  BrowserAnnotationIntent,
  BrowserGrabPayload,
  BrowserPageAnnotation
} from '../../../../../shared/browser-grab-types'
import type { BrowserContextMenuRequestedEvent } from '../../../../../shared/browser-guest-events'
import type { BrowserPage as BrowserPageState } from '../../../../../shared/browser-workspace-types'
import type { RuntimeBrowserClientPlacement } from '../../../../../shared/runtime-browser-placement'
import type { GrabModeHook } from '../annotate/useGrabMode'
import type { BrowserOverlayViewport, OverlayRectSource } from './browser-annotation-geometry'

export type BrowserTabPageState = Partial<
  Pick<
    BrowserPageState,
    'title' | 'loading' | 'faviconUrl' | 'canGoBack' | 'canGoForward' | 'loadError'
  >
>

export type BrowserPageUrlSetter = (
  tabId: string,
  url: string,
  options?: { preserveLoadError?: boolean }
) => void

export type BrowserChromeShortcutScope = 'focused' | 'inactive' | 'owned-target'

export type ClientHostedBrowserPagePaneProps = {
  browserTab: BrowserPageState
  workspaceId: string
  runtimeEnvironmentId: string
  worktreeId: string
  /** Null while the tab is still an optimistic stage: the host mints the placement, not this client. */
  placement: RuntimeBrowserClientPlacement | null
  isActive: boolean
  chromeShortcutScope: BrowserChromeShortcutScope
  onUpdatePageState: (tabId: string, updates: BrowserTabPageState) => void
  onSetUrl: BrowserPageUrlSetter
}

export type { GrabIntent } from '../../../../../shared/browser-grab-types'

export type BrowserPageContextMenuState = Pick<
  BrowserContextMenuRequestedEvent,
  'linkUrl' | 'pageUrl' | 'selectionText' | 'editable' | 'image' | 'extensionMenu'
> & {
  x: number
  y: number
  /** Where the click landed in the guest's own viewport, for inspect and copy-image. */
  pagePoint: { x: number; y: number }
}

export type BrowserPageGrabToastState = {
  message: string
  type: 'success' | 'error'
  x: number
  y: number
  below: boolean
  payload: BrowserGrabPayload | null
}

export type BrowserPageGrabAnnotationsOptions = {
  /** Scopes the stored annotations. Stable for the life of the surface. */
  browserTabId: string
  /** The guest's tool identity. A preview retains its browser page id when its grant changes. */
  toolTargetId?: string
  isActive: boolean
  grab: GrabModeHook
  containerRef: MutableRefObject<HTMLDivElement | null>
  trackingContainer?: HTMLDivElement | null
  trackingScroller?: HTMLDivElement | null
  /** The guest's drawn surface: a webview, or a streamed frame scaled from the remote viewport. */
  guestSurfaceRef: RefObject<OverlayRectSource | null>
  setBrowserOverlayViewport: Dispatch<SetStateAction<BrowserOverlayViewport>>
  browserAnnotationsLength: number
}

export type BrowserPageRecoveryNavigationValidation = {
  committed: boolean
  started: boolean
  targetUrl: string
}

export type BrowserPageNavigateEvent = {
  url?: string
  isMainFrame?: boolean
}

export type BrowserPageFailLoadEvent = {
  errorCode?: number
  errorDescription?: string
  validatedURL?: string
  isMainFrame?: boolean
}
export type BrowserPageAnnotationTrayProps = {
  browserAnnotations: BrowserPageAnnotation[]
  currentUrl?: string
  annotationTraySendOpen: boolean
  handleAnnotationTraySendOpenChange: (open: boolean) => void
  worktreeId: string
  activeGroupId: string | undefined
  browserAnnotationsPrompt: string
  includePageDetails: boolean
  handleIncludePageDetailsChange: (include: boolean) => void
  handleBrowserAnnotationsSentToAgent: () => void
  handleBrowserAnnotationsHandedOff: (delivered: Promise<unknown>) => void
  handleCopyBrowserAnnotations: () => void
  browserAnnotationsCopied: boolean
  handleClearBrowserAnnotations: () => void
  handleDeleteBrowserAnnotation: (annotationId: string) => void
  handleUpdateBrowserAnnotation: (
    annotationId: string,
    comment: string,
    intent: BrowserAnnotationIntent,
    imagePaths: string[]
  ) => void
}
