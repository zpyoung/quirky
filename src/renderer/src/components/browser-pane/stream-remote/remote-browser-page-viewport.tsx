import { useCallback, useMemo, useState } from 'react'
import { Globe, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { isBlankBrowserUrl } from '@/lib/browser-palette-search'
import type {
  BrowserCertificateFailure,
  BrowserCertificateProceedResult,
  BrowserPage as BrowserPageState
} from '../../../../../shared/browser-workspace-types'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser'
import { resolveRemoteFailureExternalUrl } from '../../../../../shared/browser-url'
import type { BrowserScreencastFrameMetadata } from '../../../../../shared/browser-screencast-protocol'
import { getRemoteBrowserCursor, getRemoteBrowserFrameStyle } from './remote-browser-frame-style'
import type { BrowserScreencastPointer } from '../../../../../shared/runtime-browser-contracts'
import { toDisplayUrl } from '../describe-page/browser-page-url-display'
import { MarkupOverlay } from '../annotate/MarkupOverlay'
import type { MarkupModeController } from '../annotate/useMarkupMode'
import { BrowserLoadFailureOverlay } from '../navigate/browser-load-failure-overlay'
import { ReopenBrowserPageOnServerButton } from '../ReopenBrowserPageOnServerButton'
import { resolveActiveBrowserLoadFailure } from '../navigate/browser-load-failure-for-url'
import { BrowserNewTabPage } from '../new-tab/BrowserNewTabPage'
import {
  canReconnectRemoteBrowserStream,
  type RemoteBrowserStreamStatus
} from './remote-browser-stream-status'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { RemoteBrowserRuntimeTarget } from './remote-browser-page-input-model'
import {
  BrowserPageFeedbackBadge,
  type BrowserPageFeedbackBadgeHandle
} from '../assemble-chrome/browser-page-feedback-badge'
import {
  recordRemoteBrowserInputAnchor,
  RemoteBrowserKeyboardProxy
} from './remote-browser-keyboard-proxy'
import { useBrowserAgentCursor } from '../agent-cursor/use-browser-agent-cursor'

import type { BrowserAnnotatePaletteController } from '../annotate/use-browser-annotate-palette'
import { useRemoteBrowserTouchKeyboard } from './use-remote-browser-touch-keyboard'
import type { SendRemoteBrowserKeyboardInput } from './use-remote-browser-page-keyboard'

export function RemoteBrowserPageViewport({
  remoteViewportRef,
  attachFileDrop,
  onWorkspaceFileDragOver,
  onWorkspaceFileDrop,
  imageRef,
  keyboardProxyRef,
  feedbackBadgeRef,
  findOverlay,
  onCloseFind,
  selectPopup,
  inputBlocked,
  pagePointer,
  driverOverlay,
  frameUrl,
  frameMetadata,
  busy,
  markup,
  palette,
  drawControls,
  browserTab,
  remoteError,
  streamStatus,
  remoteCertificateTrustSupported,
  certificateFailure,
  remotePageHandle,
  activeRuntimeEnvironmentId,
  worktreeId,
  runtimeWorktree,
  runtimeTarget,
  isActive,
  onGoto,
  onNavigateToUrl,
  onReconnect,
  handleRemotePointerDown,
  handleRemotePointerUp,
  handleRemoteContextMenu,
  handleRemoteScreenshotKeyDown,
  handleRemoteScreenshotPaste,
  handleRemoteTextInput,
  sendRemoteKeyboardInput,
  handleRemotePointerMove,
  annotateOverlays
}: {
  remoteViewportRef: React.RefObject<HTMLDivElement | null>
  attachFileDrop?: React.RefCallback<HTMLDivElement>
  onWorkspaceFileDragOver?: React.DragEventHandler<HTMLDivElement>
  onWorkspaceFileDrop?: React.DragEventHandler<HTMLDivElement>
  imageRef: React.RefObject<HTMLImageElement | null>
  keyboardProxyRef: React.RefObject<HTMLTextAreaElement | null>
  feedbackBadgeRef: React.RefObject<BrowserPageFeedbackBadgeHandle | null>
  findOverlay?: React.ReactNode
  onCloseFind: () => void
  selectPopup?: React.ReactNode
  inputBlocked?: boolean
  pagePointer?: BrowserScreencastPointer | null
  driverOverlay?: React.ReactNode
  frameUrl: string | null
  frameMetadata: BrowserScreencastFrameMetadata | null
  busy: boolean
  markup: MarkupModeController
  palette?: BrowserAnnotatePaletteController
  drawControls?: HTMLDivElement | null
  browserTab: BrowserPageState
  remoteError: string | null
  streamStatus: RemoteBrowserStreamStatus
  remoteCertificateTrustSupported: boolean
  certificateFailure: BrowserCertificateFailure | null
  remotePageHandle: RemoteBrowserPageHandle | null
  activeRuntimeEnvironmentId: string
  worktreeId: string
  runtimeWorktree: string
  runtimeTarget: () => RemoteBrowserRuntimeTarget | null
  isActive: boolean
  onGoto: (url: string) => Promise<void>
  /** The address bar's submit path, which also parks a URL typed before the host page exists. */
  onNavigateToUrl: (url: string) => void
  onReconnect: () => void
  handleRemotePointerDown: (event: React.PointerEvent<HTMLImageElement>) => void
  handleRemotePointerUp: (event: React.PointerEvent<HTMLImageElement>) => void
  handleRemoteContextMenu: (event: React.MouseEvent<HTMLImageElement>) => void
  handleRemoteScreenshotKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void
  handleRemoteScreenshotPaste: (event: React.ClipboardEvent<HTMLElement>) => void
  handleRemoteTextInput: React.ReactEventHandler<HTMLTextAreaElement>
  sendRemoteKeyboardInput: SendRemoteBrowserKeyboardInput
  handleRemotePointerMove: ((event: React.PointerEvent<HTMLImageElement>) => void) | undefined
  annotateOverlays: React.ReactNode
}): React.JSX.Element {
  const hasViewportPreset = Boolean(browserTab.viewportPresetId)
  const agentCursorHost = useCallback(() => remoteViewportRef.current, [remoteViewportRef])
  useBrowserAgentCursor(browserTab.id, imageRef, agentCursorHost)
  const [pointerOnFrame, setPointerOnFrame] = useState(false)
  const cursor = pagePointer?.cursor
  const remoteFrameStyle = useMemo(
    () => ({
      ...getRemoteBrowserFrameStyle(frameMetadata, hasViewportPreset),
      cursor: getRemoteBrowserCursor(cursor)
    }),
    [frameMetadata, hasViewportPreset, cursor]
  )
  const touchKeyboard = useRemoteBrowserTouchKeyboard(sendRemoteKeyboardInput)
  const { attach } = touchKeyboard
  const attachKeyboard = useCallback(
    (node: HTMLTextAreaElement | null) => {
      keyboardProxyRef.current = node
      attach(node)
    },
    [attach, keyboardProxyRef]
  )
  const touchKeyboardEnabled = isActive && !inputBlocked && !busy && !markup.isActive
  // Why: hosts clear the error when a re-attempt starts; hold it until this pane's command settles.
  const [standingFailure, setStandingFailure] = useState(browserTab.loadError)
  if (
    browserTab.loadError !== standingFailure &&
    (browserTab.loadError || (!browserTab.loading && !busy))
  ) {
    setStandingFailure(browserTab.loadError)
  }
  const loadError =
    browserTab.loadError ?? resolveActiveBrowserLoadFailure(standingFailure, browserTab.url)
  const remoteFailureUrl = loadError?.validatedUrl ?? browserTab.url
  const remoteFailureExternalUrl = resolveRemoteFailureExternalUrl(remoteFailureUrl)
  const showRemoteFailureOverlay = Boolean(loadError) && !isBlankBrowserUrl(remoteFailureUrl)

  return (
    <div
      ref={attachFileDrop ?? remoteViewportRef}
      onDragOver={onWorkspaceFileDragOver}
      onDrop={onWorkspaceFileDrop}
      tabIndex={-1}
      onPointerDownCapture={(event) => {
        recordRemoteBrowserInputAnchor(event)
        if (
          (event.pointerType === 'touch' || event.pointerType === 'pen') &&
          event.target !== imageRef.current
        ) {
          touchKeyboard.cancelTap()
        }
      }}
      // Why a size container: the frame letterboxes itself in cq units of this pane.
      className="@container-size relative min-h-0 flex-1 overflow-hidden bg-background"
    >
      {markup.isActive && markup.baseImage ? (
        // Why the frame's own box: markup draws over the letterboxed page, not the whole pane.
        <div className="absolute top-0 left-0" style={remoteFrameStyle}>
          <MarkupOverlay
            baseImage={markup.baseImage}
            busy={markup.state === 'composing'}
            onComplete={(input) => void markup.complete(input)}
            onCancel={palette?.close ?? markup.cancel}
            initialDocument={markup.initialDocument}
            onDocumentChange={markup.updateDocument}
            ownsKeys={palette?.ownsKeys}
            controlsContainer={drawControls}
            paletteControls={Boolean(drawControls)}
          />
        </div>
      ) : null}
      {frameUrl ? (
        <img
          data-testid="remote-browser-frame"
          ref={imageRef}
          src={frameUrl}
          alt=""
          tabIndex={-1}
          inert={inputBlocked}
          style={remoteFrameStyle}
          className="absolute top-0 left-0 max-w-none cursor-default bg-white outline-none"
          onPointerDown={(event) => {
            if (touchKeyboardEnabled) {
              touchKeyboard.trackDown(event)
            }
            handleRemotePointerDown(event)
          }}
          onPointerEnter={() => setPointerOnFrame(true)}
          onPointerLeave={() => {
            setPointerOnFrame(false)
            touchKeyboard.cancelTap()
          }}
          onPointerCancel={(event) => {
            touchKeyboard.cancelTap()
            handleRemotePointerUp(event)
          }}
          onLostPointerCapture={(event) => {
            touchKeyboard.cancelTap()
            handleRemotePointerUp(event)
          }}
          onPointerMove={(event) => {
            touchKeyboard.trackMove(event)
            handleRemotePointerMove?.(event)
          }}
          onPointerUp={(event) => {
            handleRemotePointerUp(event)
            if (touchKeyboardEnabled) {
              touchKeyboard.activateOnTap(event)
            } else {
              touchKeyboard.cancelTap()
            }
          }}
          onContextMenu={handleRemoteContextMenu}
          draggable={false}
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center px-6 text-center">
          <div className="flex max-w-sm flex-col items-center gap-2">
            {busy ? (
              <Loader2 className="size-5 animate-spin text-muted-foreground" />
            ) : (
              <Globe className="size-5 text-muted-foreground" />
            )}
            <div className="text-sm font-medium text-foreground">
              {busy
                ? translate(
                    'auto.components.browser.pane.BrowserPane.b313a7275b',
                    'Opening remote browser'
                  )
                : translate(
                    'auto.components.browser.pane.BrowserPane.572046436a',
                    'Remote browser'
                  )}
            </div>
            <div className="text-xs leading-5 text-muted-foreground">
              {translate(
                'auto.components.browser.pane.BrowserPane.bbe8f15e83',
                'This pane is rendered from the active runtime server.'
              )}
            </div>
          </div>
        </div>
      )}
      {frameUrl && !inputBlocked ? (
        <RemoteBrowserKeyboardProxy
          ref={attachKeyboard}
          aria-label={translate('browser.remote.pageInput', 'Remote page input')}
          onKeyDown={(event) => {
            if (
              event.key === 'Escape' &&
              !event.nativeEvent.isComposing &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.altKey &&
              !event.shiftKey
            ) {
              onCloseFind()
            }
            if (touchKeyboard.isActive()) {
              touchKeyboard.proxyHandlers.onKeyDown(event, handleRemoteScreenshotKeyDown)
            } else {
              handleRemoteScreenshotKeyDown(event)
            }
          }}
          onKeyUp={touchKeyboard.proxyHandlers.onKeyUp}
          onBlur={touchKeyboard.proxyHandlers.onBlur}
          onPaste={handleRemoteScreenshotPaste}
          onInput={(event) => {
            if (touchKeyboard.isActive()) {
              touchKeyboard.proxyHandlers.onInput(event)
            } else {
              handleRemoteTextInput(event)
            }
          }}
          onCompositionStart={() => {
            if (touchKeyboard.isActive()) {
              touchKeyboard.proxyHandlers.onCompositionStart()
            }
          }}
          onCompositionEnd={(event) => {
            if (touchKeyboard.isActive()) {
              touchKeyboard.proxyHandlers.onCompositionEnd(event)
            } else {
              handleRemoteTextInput(event)
            }
          }}
        />
      ) : null}
      {isBlankBrowserUrl(browserTab.url) ? (
        <BrowserNewTabPage worktreeId={worktreeId} onOpenUrl={onNavigateToUrl} />
      ) : null}
      {annotateOverlays}
      <BrowserPageFeedbackBadge ref={feedbackBadgeRef} />
      {findOverlay}
      {selectPopup}
      {frameUrl && pointerOnFrame && !inputBlocked && pagePointer?.targetUrl ? (
        <div
          aria-hidden
          className="pointer-events-none absolute bottom-1 left-1 z-30 max-w-[calc(100%-0.5rem)] truncate rounded-md border border-border bg-popover px-2 py-0.5 text-xs text-popover-foreground shadow-xs"
        >
          {toDisplayUrl(pagePointer.targetUrl)}
        </div>
      ) : null}
      {showRemoteFailureOverlay && loadError ? (
        <BrowserLoadFailureOverlay
          loadError={loadError}
          externalUrl={remoteFailureExternalUrl}
          // Why: reloading the server's error page only refreshes it; re-attempt the URL that failed.
          onRetry={() => onGoto(remoteFailureUrl)}
          autoRetry={{
            active: isActive,
            loading: browserTab.loading
          }}
          onOpenExternal={(url) => void window.api.shell.openUrl(url)}
          certificateFailure={remoteCertificateTrustSupported ? certificateFailure : null}
          expectedBrowserPageId={
            remotePageHandle?.environmentId === activeRuntimeEnvironmentId
              ? remotePageHandle.remotePageId
              : null
          }
          onProceedCertificate={async (challengeId) => {
            const target = runtimeTarget()
            if (
              !target ||
              remotePageHandle?.environmentId !== target.environmentId ||
              remotePageHandle.remotePageId !== certificateFailure?.browserPageId
            ) {
              return { ok: false, reason: 'missing' }
            }
            return callRuntimeRpc<BrowserCertificateProceedResult>(
              target,
              'browser.certificate.proceed',
              {
                worktree: runtimeWorktree,
                page: remotePageHandle.remotePageId,
                challengeId
              },
              { timeoutMs: 15_000, suppressFeatureInteraction: true }
            )
          }}
        />
      ) : null}
      {/* Why the reconnect control also opens this toast: the control renders inside it, so
          gating the toast on the message alone made an empty message ('' from a host that failed
          with no text) swallow the user's only way back — the original stranding bug, reachable
          through three sites that forward host-supplied text into `stopped`. */}
      {remoteError || canReconnectRemoteBrowserStream(streamStatus) ? (
        <div
          data-testid="remote-browser-stream-error"
          role="status"
          aria-live="polite"
          // Why z-30: the load-failure overlay is a z-20 full-pane sheet, so without this the
          // Reconnect control renders beneath it and silently swallows every click — the user's
          // only way back, present but unusable, whenever the page also failed to load.
          className="absolute bottom-4 left-1/2 z-30 flex max-w-md -translate-x-1/2 items-center gap-2 rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
        >
          <span>{remoteError}</span>
          {/* Why: the runtime refuses server screencast for a client-placed page, so reconnecting
              can never render it here. A new server-placed page is the only way through. */}
          {remotePageHandle?.placement?.kind === 'client' ? (
            <ReopenBrowserPageOnServerButton
              environmentId={remotePageHandle.environmentId}
              worktreeId={worktreeId}
              browserPageId={browserTab.id}
              lastCommittedUrl={browserTab.url}
              className="h-6 shrink-0 px-2 text-xs"
            />
          ) : null}
          {canReconnectRemoteBrowserStream(streamStatus) ? (
            <Button
              size="sm"
              variant="secondary"
              className="h-6 shrink-0 px-2 text-xs"
              onClick={onReconnect}
            >
              {translate('auto.components.browser.pane.BrowserPane.b71dc3d930', 'Reconnect')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {driverOverlay}
    </div>
  )
}
