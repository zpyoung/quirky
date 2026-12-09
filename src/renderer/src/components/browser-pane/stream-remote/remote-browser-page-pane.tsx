import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { BROWSER_CERTIFICATE_TRUST_RUNTIME_CAPABILITY } from '../../../../../shared/protocol-version'
import {
  BROWSER_GRAB_RUNTIME_CAPABILITY,
  BROWSER_GRAB_V2_RUNTIME_CAPABILITY
} from '../../../../../shared/browser-runtime-capabilities'
import type { BrowserPage as BrowserPageState } from '../../../../../shared/browser-workspace-types'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { convertBrowserPageToWorkspaceDoc } from '@/lib/file-preview'
import { openWorkspaceBrowserTab } from '@/lib/workspace-browser-tab-open'
import { resolveBrowserSourceUnifiedTab } from '@/lib/browser-workspace-source-resolution'
import { useBrowserPageChromeFocus } from '../assemble-chrome/use-browser-page-chrome-focus'
import { useBrowserAddressBarEditSession } from '../assemble-chrome/use-browser-address-bar-edit-session'
import { useElementGuestFocus } from '../assemble-chrome/browser-page-guest-focus'
import { consumeBrowserPageDeferredNavigation } from '../navigate/browser-page-deferred-navigation'
import {
  isRemoteBrowserStreamBusy,
  remoteBrowserStreamNotice
} from './remote-browser-stream-status'
import type {
  BrowserChromeShortcutScope,
  BrowserPageUrlSetter,
  BrowserTabPageState
} from '../describe-page/browser-page-types'
import type { RemoteBrowserPaneNotice } from './remote-browser-page-input-model'
import { useRemoteBrowserPageLifecycle } from './use-remote-browser-page-lifecycle'
import { useRemoteBrowserPageStream } from './use-remote-browser-page-stream'
import { useRemoteBrowserPageNavigation } from './use-remote-browser-page-navigation'
import {
  useRemoteBrowserPageInput,
  useRemoteBrowserPageInputQueue
} from './use-remote-browser-page-input'
import { useRemoteBrowserPageChromeChords } from './use-remote-browser-page-chrome-chords'
import { useRemoteBrowserPagePointerHistory } from './use-remote-browser-page-pointer-history'
import { useRemoteBrowserPageWheel } from './use-remote-browser-page-wheel'
import {
  RemoteBrowserPageContextMenu,
  useRemoteBrowserPageContextMenu
} from './remote-browser-page-context-menu'
import { RemoteBrowserPageToolbar } from './remote-browser-page-toolbar'
import { RemoteBrowserPageViewport } from './remote-browser-page-viewport'
import { useRemoteBrowserPageAnnotate } from './use-remote-browser-page-annotate'

export function RemoteBrowserPagePane({
  browserTab,
  workspaceId,
  runtimeEnvironmentId,
  worktreeId,
  isActive,
  chromeShortcutScope,
  onUpdatePageState,
  onSetUrl
}: {
  browserTab: BrowserPageState
  workspaceId: string
  runtimeEnvironmentId: string
  worktreeId: string
  isActive: boolean
  chromeShortcutScope: BrowserChromeShortcutScope
  onUpdatePageState: (tabId: string, updates: BrowserTabPageState) => void
  onSetUrl: BrowserPageUrlSetter
}): React.JSX.Element {
  const activeRuntimeEnvironmentId = runtimeEnvironmentId
  const addressBarInputRef = useRef<HTMLInputElement | null>(null)
  const imageRef = useRef<HTMLImageElement | null>(null)
  const remoteViewportRef = useRef<HTMLDivElement | null>(null)
  // Why: the screencast <img> only exists once a frame lands, so before the first one the
  // viewport is the only place guest focus can go.
  const guestFocus = useElementGuestFocus(imageRef, remoteViewportRef)
  const { startAddressBarFocusGrab } = useBrowserPageChromeFocus({
    browserTabId: browserTab.id,
    workspaceId,
    isActive,
    chromeShortcutScope,
    addressBarInputRef,
    guestFocus
  })
  const { addressBarValue, setAddressBarValue, setAddressBarValueFromPage, addressBarEditSession } =
    useBrowserAddressBarEditSession({
      pageId: browserTab.id,
      url: browserTab.url,
      addressBarInputRef,
      startAddressBarFocusGrab
    })
  // Pane-owned notices, split by what they are ABOUT, because that decides who outranks whom:
  //
  //   'direct'      — feedback on what the user just did (URL validation). Always shown: it is the
  //                   only response to their action, and suppressing it makes Enter look broken.
  //   'consequence' — an operation that failed BECAUSE the stream is down (input, navigation RPCs).
  //                   Outranked by the stream's own notice, which explains the cause; otherwise
  //                   these repaint raw transport text over it on every stray click.
  //
  // Kept as one slot so the newest notice replaces the previous one, as a single toast should.
  const [paneNotice, setPaneNotice] = useState<RemoteBrowserPaneNotice | null>(null)
  const [paneBusy, setPaneBusy] = useState(false)
  const certificateFailure = useAppStore(
    (s) => s.browserCertificateFailuresByPageId[browserTab.id] ?? null
  )
  const remotePageHandle = useAppStore(
    (s) => s.remoteBrowserPageHandlesByPageId[browserTab.id] ?? null
  )
  const stagedPage = remotePageHandle?.staged === true

  // Why: runtimes predating browser.certificate-trust.v1 can't honor a proceed request, so hide "Proceed Anyway" until support is advertised.
  const [remoteCertificateTrustSupported, setRemoteCertificateTrustSupported] = useState(false)
  const remoteCertificateEnvironmentId = remotePageHandle?.environmentId ?? null
  const certificateChallengeId = certificateFailure?.challengeId ?? null
  useEffect(() => {
    if (!remoteCertificateEnvironmentId || !certificateChallengeId) {
      setRemoteCertificateTrustSupported(false)
      return
    }
    let cancelled = false
    void runtimeEnvironmentSupportsCapability(
      remoteCertificateEnvironmentId,
      BROWSER_CERTIFICATE_TRUST_RUNTIME_CAPABILITY
    )
      .then((supported) => {
        if (!cancelled) {
          setRemoteCertificateTrustSupported(supported)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRemoteCertificateTrustSupported(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [remoteCertificateEnvironmentId, certificateChallengeId])

  const { inputQueue, enqueueRemoteInput, clearPendingRemoteInput, resetRemoteInputQueue } =
    useRemoteBrowserPageInputQueue()

  const {
    lifecycle,
    streamStatus,
    frameUrl,
    frameMetadata,
    runtimeWorktree,
    runtimeTarget,
    createRemoteOperationToken,
    isCurrentRemoteOperationToken,
    clearStreamFrame,
    closeMissingRemotePage,
    mountedRef,
    isActiveRef,
    streamBridgeRef,
    streamFrameUrlRef,
    pendingFrameDecodeRef,
    remoteViewportSizeRef,
    remoteCssViewportSizeRef,
    remoteViewportTimerRef,
    setFrameUrl,
    setFrameMetadata
  } = useRemoteBrowserPageLifecycle({
    browserTab,
    worktreeId,
    activeRuntimeEnvironmentId,
    isActive,
    setPaneNotice,
    setPaneBusy,
    clearPendingRemoteInput,
    resetRemoteInputQueue
  })
  const canProbeGrab = isActive && !stagedPage && streamStatus.kind === 'live'
  const [grabCapabilities, setGrabCapabilities] = useState<{
    environmentId: string
    v1: boolean
    v2: boolean
  } | null>(null)
  useEffect(() => {
    if (!canProbeGrab) {
      return
    }
    let cancelled = false
    void Promise.all([
      runtimeEnvironmentSupportsCapability(runtimeEnvironmentId, BROWSER_GRAB_RUNTIME_CAPABILITY),
      runtimeEnvironmentSupportsCapability(runtimeEnvironmentId, BROWSER_GRAB_V2_RUNTIME_CAPABILITY)
    ])
      .then(([v1, v2]) => {
        if (!cancelled) {
          setGrabCapabilities({ environmentId: runtimeEnvironmentId, v1, v2 })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setGrabCapabilities(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [canProbeGrab, runtimeEnvironmentId])
  const grabV2 = grabCapabilities?.environmentId === runtimeEnvironmentId && grabCapabilities.v2
  const grabSupported =
    grabCapabilities?.environmentId === runtimeEnvironmentId &&
    (grabCapabilities.v1 || grabCapabilities.v2)

  // Derived, never stored. The stream's own notice wins over an incidental one: while the stream is
  // down every input RPC fails as a matter of course, and those failures must not overwrite the
  // message that explains why — nor can the reconnect control depend on one of them being present.
  // A stopped stream delivers no frames that could clear paneBusy, so it must force busy off.
  // A staged page has no stream to report on yet; its create is the thing still in progress.
  const busy = stagedPage
    ? true
    : streamStatus.kind === 'stopped'
      ? false
      : paneBusy || isRemoteBrowserStreamBusy(streamStatus)
  const streamNotice = remoteBrowserStreamNotice(streamStatus)
  const remoteError =
    paneNotice?.kind === 'direct' ? paneNotice.text : (streamNotice ?? paneNotice?.text ?? null)

  const remotePageTarget = {
    runtimeTarget,
    lifecycle,
    runtimeWorktree,
    createRemoteOperationToken,
    isCurrentRemoteOperationToken,
    closeMissingRemotePage
  }

  const {
    applyRemoteTabInfo,
    scheduleRemoteTabInfoRefresh,
    runRemoteNavigation,
    navigateToUrl,
    submitAddressBar
  } = useRemoteBrowserPageNavigation({
    ...remotePageTarget,
    browserTab,
    stagedPage,
    addressBarValue,
    setAddressBarValueFromPage,
    onSetUrl,
    onUpdatePageState,
    setPaneNotice,
    setPaneBusy
  })

  // Why: a URL submitted against a staged page was parked rather than sent to a host page that did
  // not exist. This pane keeps the page when the host is headless, so it owns the replay.
  useEffect(() => {
    if (stagedPage) {
      return
    }
    const deferredUrl = consumeBrowserPageDeferredNavigation(browserTab.id)
    if (deferredUrl) {
      navigateToUrl(deferredUrl)
    }
  }, [browserTab.id, navigateToUrl, stagedPage])

  useRemoteBrowserPageChromeChords({
    chromeShortcutScope,
    workspaceId,
    runRemoteNavigation,
    setPaneNotice
  })
  useRemoteBrowserPagePointerHistory({ isActive, remoteViewportRef, runRemoteNavigation })

  // Why: focus given to the pane before the first frame can only land on the viewport, but the
  // screencast <img> is what carries key input — hand it over as soon as there is one.
  const hasStreamFrame = frameUrl !== null
  useEffect(() => {
    if (!hasStreamFrame || document.activeElement !== remoteViewportRef.current) {
      return
    }
    imageRef.current?.focus()
  }, [hasStreamFrame])

  const { reconnectRemoteStream } = useRemoteBrowserPageStream({
    activeRuntimeEnvironmentId,
    browserPageId: browserTab.id,
    isActive,
    lifecycle,
    stagedPage,
    runtimeWorktree,
    runtimeTarget,
    remoteViewportRef,
    remoteViewportSizeRef,
    remoteCssViewportSizeRef,
    remoteViewportTimerRef,
    streamFrameUrlRef,
    pendingFrameDecodeRef,
    streamBridgeRef,
    isActiveRef,
    applyTabInfo: applyRemoteTabInfo,
    clearStreamFrame,
    closeMissingRemotePage,
    clearPendingRemoteInput,
    setPaneNotice,
    setPaneBusy,
    setFrameUrl,
    setFrameMetadata
  })

  const {
    markup,
    palette,
    drawControls,
    pickerAvailable,
    annotateTools,
    annotateBanner,
    annotateOverlays,
    pagePointerOwned
  } = useRemoteBrowserPageAnnotate({
    browserTab,
    workspaceId,
    worktreeId,
    isActive,
    chromeShortcutScope,
    busy,
    frameUrl,
    stagedPage,
    grabSupported,
    grabV2,
    imageRef,
    remoteViewportRef,
    runtimeEnvironmentId,
    remotePageId:
      remotePageHandle?.environmentId === runtimeEnvironmentId
        ? remotePageHandle.remotePageId
        : null,
    runtimeWorktree,
    inputQueue
  })

  const {
    getRemoteImagePoint,
    handleRemotePointerDown,
    handleRemotePointerUp,
    handleRemotePointerMove,
    handleRemoteScreenshotKeyDown,
    handleRemoteScreenshotPaste
  } = useRemoteBrowserPageInput({
    ...remotePageTarget,
    busy,
    pickerAvailable,
    pagePointerOwned,
    multiPickAvailable: grabV2,
    inputQueue,
    imageRef,
    remoteViewportRef,
    remoteCssViewportSizeRef,
    remoteViewportSizeRef,
    frameMetadata,
    enqueueRemoteInput,
    scheduleRemoteTabInfoRefresh,
    setPaneNotice
  })

  useRemoteBrowserPageWheel({
    ...remotePageTarget,
    busy,
    imageRef,
    remoteViewportRef,
    frameUrl,
    getRemoteImagePoint,
    inputQueue,
    scheduleRemoteTabInfoRefresh,
    setPaneNotice
  })

  const { contextMenu, setContextMenu, handleRemoteContextMenu } = useRemoteBrowserPageContextMenu({
    ...remotePageTarget,
    busy,
    pagePointerOwned,
    browserTabUrl: browserTab.url,
    imageRef,
    getRemoteImagePoint,
    enqueueRemoteInput,
    mountedRef,
    setPaneNotice
  })

  return (
    // The testid scopes E2E queries to this pane: a workspace can hold more than one browser pane,
    // and controls like the address bar are otherwise ambiguous across them.
    <div
      data-testid="remote-browser-pane"
      className="relative flex h-full min-h-0 flex-1 flex-col bg-background"
    >
      {contextMenu ? (
        <RemoteBrowserPageContextMenu
          contextMenu={contextMenu}
          onDismiss={() => setContextMenu(null)}
          onOpenLinkInQuirkyBrowser={() => {
            const linkUrl = contextMenu.linkUrl!
            setContextMenu(null)
            const sourceUnifiedTab = resolveBrowserSourceUnifiedTab(
              useAppStore.getState(),
              browserTab.id,
              worktreeId
            )
            void openWorkspaceBrowserTab({
              workspaceId: worktreeId,
              url: linkUrl,
              ...(sourceUnifiedTab ? { afterTabId: sourceUnifiedTab.id } : {}),
              focusOnCreate: false,
              selectWorktree: false,
              intent: { kind: 'url' },
              expectedRuntimeEnvironmentId: runtimeEnvironmentId,
              placementPreference: 'server'
            }).catch((error) => {
              setPaneNotice({
                kind: 'direct',
                text: error instanceof Error ? error.message : String(error)
              })
            })
          }}
          onNavigate={(method) => {
            void runRemoteNavigation(method)
            setContextMenu(null)
          }}
        />
      ) : null}
      <RemoteBrowserPageToolbar
        runtimeEnvironmentId={runtimeEnvironmentId}
        addressBarValue={addressBarValue}
        onAddressBarChange={setAddressBarValue}
        onSubmitAddressBar={submitAddressBar}
        onNavigateToUrl={navigateToUrl}
        onOpenWorkspaceDoc={(docLocation) =>
          convertBrowserPageToWorkspaceDoc(browserTab.id, docLocation)
        }
        addressBarInputRef={addressBarInputRef}
        addressBarEditSession={addressBarEditSession}
        busy={busy}
        loading={browserTab.loading}
        loadFailed={browserTab.loadError !== null}
        pickerAvailable={pickerAvailable}
        annotateTools={annotateTools}
        onBack={() => void runRemoteNavigation('browser.back')}
        onForward={() => void runRemoteNavigation('browser.forward')}
        onReload={() => void runRemoteNavigation('browser.reload')}
      />
      {annotateBanner}
      <RemoteBrowserPageViewport
        remoteViewportRef={remoteViewportRef}
        imageRef={imageRef}
        frameUrl={frameUrl}
        frameMetadata={frameMetadata}
        busy={busy}
        markup={markup}
        browserTab={browserTab}
        remoteError={remoteError}
        streamStatus={streamStatus}
        remoteCertificateTrustSupported={remoteCertificateTrustSupported}
        certificateFailure={certificateFailure}
        remotePageHandle={remotePageHandle}
        activeRuntimeEnvironmentId={activeRuntimeEnvironmentId}
        worktreeId={worktreeId}
        runtimeWorktree={runtimeWorktree}
        runtimeTarget={runtimeTarget}
        isActive={isActive}
        onGoto={(url) => runRemoteNavigation('browser.goto', url)}
        onNavigateToUrl={navigateToUrl}
        onReconnect={reconnectRemoteStream}
        handleRemotePointerDown={handleRemotePointerDown}
        handleRemotePointerUp={handleRemotePointerUp}
        handleRemoteContextMenu={handleRemoteContextMenu}
        handleRemoteScreenshotKeyDown={handleRemoteScreenshotKeyDown}
        handleRemoteScreenshotPaste={handleRemoteScreenshotPaste}
        handleRemotePointerMove={handleRemotePointerMove}
        annotateOverlays={annotateOverlays}
        palette={palette}
        drawControls={drawControls}
      />
    </div>
  )
}
