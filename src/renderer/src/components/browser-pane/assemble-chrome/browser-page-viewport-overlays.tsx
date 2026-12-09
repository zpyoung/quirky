import {
  useCallback,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction
} from 'react'
import {
  BrowserPageFeedbackBadge,
  type BrowserPageFeedbackBadgeHandle
} from './browser-page-feedback-badge'
import { BrowserLinkStatusBubble } from './browser-link-status-bubble'
import { useBrowserAgentCursor } from '../agent-cursor/use-browser-agent-cursor'
import type {
  BrowserCertificateFailure,
  BrowserLoadError,
  BrowserPage as BrowserPageState
} from '../../../../../shared/browser-workspace-types'
import { BROWSER_GUEST_RECOVERY_ERROR_CODE } from '../host-guest/browser-page-guest-recovery'
import { BrowserLoadFailureOverlay } from '../navigate/browser-load-failure-overlay'
import { useSshWorkspaceBrowserLoadFailureRoute } from '../use-ssh-workspace-browser-route'
import type { BrowserLoadFailureAutoRetry } from '../navigate/browser-load-failure-auto-retry'
import BrowserFind from './BrowserFind'
import { BrowserNewTabPage } from '../new-tab/BrowserNewTabPage'
import { BrowserGuestAnnotateOverlays } from '../annotate/browser-guest-annotate-overlays'
import type { MarkupModeController } from '../annotate/useMarkupMode'
import type { BrowserAnnotatePaletteController } from '../annotate/use-browser-annotate-palette'
import type { GrabModeHook } from '../annotate/useGrabMode'
import type { BrowserOverlayViewport } from '../describe-page/browser-annotation-geometry'
import { retryBrowserTabLoad } from '../describe-page/browser-page-url-display'
import type { BrowserTabPageState } from '../describe-page/browser-page-types'
import type { BrowserPageAnnotationSend } from '../annotate/use-browser-page-annotation-send'
import type { BrowserPageGrabAnnotations } from '../annotate/use-browser-page-grab-annotations'

export function BrowserPageViewportOverlays({
  markup,
  palette,
  feedbackBadgeRef,
  findOpen,
  setFindOpen,
  webviewRef,
  showFailureOverlay,
  browserTab,
  failureExternalUrl,
  onUpdatePageStateRef,
  retryGuestRecoveryRef,
  certificateFailure,
  sshRouted,
  autoRetry,
  isBlankTab,
  navigateToUrl,
  containerRef,
  markupPortalContainer,
  markupControlsContainer,
  browserOverlayViewport,
  worktreeId,
  importProfileId,
  grab,
  annotationSend,
  grabAnnotations
}: {
  markup: MarkupModeController
  palette?: BrowserAnnotatePaletteController
  feedbackBadgeRef: RefObject<BrowserPageFeedbackBadgeHandle | null>
  findOpen: boolean
  setFindOpen: Dispatch<SetStateAction<boolean>>
  webviewRef: MutableRefObject<Electron.WebviewTag | null>
  showFailureOverlay: boolean
  browserTab: BrowserPageState
  failureExternalUrl: string | null
  onUpdatePageStateRef: MutableRefObject<(tabId: string, updates: BrowserTabPageState) => void>
  retryGuestRecoveryRef: MutableRefObject<() => void>
  certificateFailure: BrowserCertificateFailure | null
  sshRouted: boolean
  autoRetry: Omit<BrowserLoadFailureAutoRetry, 'loading'>
  isBlankTab: boolean
  navigateToUrl: (url: string) => void
  containerRef: RefObject<HTMLDivElement | null>
  markupPortalContainer: HTMLDivElement | null
  markupControlsContainer: HTMLDivElement | null
  browserOverlayViewport: BrowserOverlayViewport
  worktreeId: string
  importProfileId: string | null
  grab: GrabModeHook
  annotationSend: BrowserPageAnnotationSend
  grabAnnotations: BrowserPageGrabAnnotations
}): React.JSX.Element {
  const getAgentCursorHost = useCallback(() => containerRef.current, [containerRef])
  useBrowserAgentCursor(browserTab.id, webviewRef, getAgentCursorHost)
  return (
    <>
      <BrowserGuestAnnotateOverlays
        markup={markup}
        palette={palette}
        findOpen={findOpen}
        toolTargetId={browserTab.id}
        grab={grab}
        annotationSend={annotationSend}
        grabAnnotations={grabAnnotations}
        markupPortalContainer={markupPortalContainer}
        markupControlsContainer={markupControlsContainer}
        containerRef={containerRef}
        guestSurfaceRef={webviewRef}
        browserOverlayViewport={browserOverlayViewport}
        worktreeId={worktreeId}
        currentUrl={browserTab.url}
      />
      <BrowserPageFeedbackBadge ref={feedbackBadgeRef} />
      <BrowserFind
        browserPageId={browserTab.id}
        isOpen={findOpen}
        onClose={() => setFindOpen(false)}
        webviewRef={webviewRef}
      />
      <BrowserLinkStatusBubble browserPageId={browserTab.id} />
      {showFailureOverlay && browserTab.loadError ? (
        <BrowserPageLoadFailure
          browserTab={browserTab}
          loadError={browserTab.loadError}
          failureExternalUrl={failureExternalUrl}
          certificateFailure={certificateFailure}
          sshRouted={sshRouted}
          worktreeId={worktreeId}
          autoRetry={autoRetry}
          onRetry={() => {
            const webview = webviewRef.current
            if (!webview) {
              return
            }
            onUpdatePageStateRef.current(browserTab.id, { loading: true })
            if (browserTab.loadError?.code === BROWSER_GUEST_RECOVERY_ERROR_CODE) {
              retryGuestRecoveryRef.current()
              return
            }
            retryBrowserTabLoad(webview, browserTab, onUpdatePageStateRef.current)
          }}
        />
      ) : null}
      {isBlankTab ? (
        <BrowserNewTabPage
          worktreeId={worktreeId}
          onOpenUrl={navigateToUrl}
          importProfileId={importProfileId}
        />
      ) : null}
    </>
  )
}

/** Mounted only while the page shows a failure, so its SSH-route reads cost nothing otherwise. */
function BrowserPageLoadFailure({
  browserTab,
  loadError,
  failureExternalUrl,
  certificateFailure,
  sshRouted,
  worktreeId,
  autoRetry,
  onRetry
}: {
  browserTab: BrowserPageState
  loadError: BrowserLoadError
  failureExternalUrl: string | null
  certificateFailure: BrowserCertificateFailure | null
  sshRouted: boolean
  worktreeId: string
  autoRetry: Omit<BrowserLoadFailureAutoRetry, 'loading'>
  onRetry: () => void
}): React.JSX.Element {
  const ssh = useSshWorkspaceBrowserLoadFailureRoute(worktreeId)
  return (
    <BrowserLoadFailureOverlay
      loadError={loadError}
      externalUrl={failureExternalUrl}
      onRetry={onRetry}
      onOpenExternal={(url) => void window.api.shell.openUrl(url)}
      certificateFailure={certificateFailure}
      sshRoutedHint={sshRouted}
      onRecheckSshRoute={sshRouted ? ssh.recheck : null}
      route={sshRouted ? ssh.route : { routed: false }}
      autoRetry={{ ...autoRetry, loading: browserTab.loading }}
      expectedBrowserPageId={browserTab.id}
      onProceedCertificate={(challengeId) =>
        window.api.browser.proceedCertificate({ browserPageId: browserTab.id, challengeId })
      }
    />
  )
}
