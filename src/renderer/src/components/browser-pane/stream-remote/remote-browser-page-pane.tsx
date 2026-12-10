import { useEffect, useRef, useState } from 'react'
import { openPageInSystemBrowser } from '../describe-page/open-page-in-system-browser'
import { useAppStore } from '@/store'
import { BROWSER_CERTIFICATE_TRUST_RUNTIME_CAPABILITY } from '../../../../../shared/protocol-version'
import {
  BROWSER_GRAB_RUNTIME_CAPABILITY,
  BROWSER_GRAB_V2_RUNTIME_CAPABILITY,
  BROWSER_STOP_HARD_RELOAD_RUNTIME_CAPABILITY,
  BROWSER_TAB_HISTORY_STATE_RUNTIME_CAPABILITY
} from '../../../../../shared/browser-runtime-capabilities'
import type { BrowserPage as BrowserPageState } from '../../../../../shared/browser-workspace-types'
import { resolveRemoteFailureExternalUrl } from '../../../../../shared/browser-url'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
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
import { useRemoteBrowserSiteDisplay } from './use-remote-browser-site-display'
import { useRemoteBrowserPageFind } from './use-remote-browser-page-find'
import BrowserFind from '../assemble-chrome/BrowserFind'
import { BrowserMobileDriverOverlay } from '../assemble-chrome/BrowserMobileDriverOverlay'
import { useRemoteBrowserPageAnnotate } from './use-remote-browser-page-annotate'
import { useRemoteBrowserPageFileDrop } from './use-remote-browser-page-file-drop'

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
  const supportsLoadControls = useAppStore(
    (state) =>
      state.runtimeStatusByEnvironmentId
        .get(runtimeEnvironmentId)
        ?.status?.capabilities?.includes(BROWSER_STOP_HARD_RELOAD_RUNTIME_CAPABILITY) ?? false
  )
  const supportsHistoryState = useAppStore(
    (state) =>
      state.runtimeStatusByEnvironmentId
        .get(runtimeEnvironmentId)
        ?.status?.capabilities?.includes(BROWSER_TAB_HISTORY_STATE_RUNTIME_CAPABILITY) ?? false
  )
  const addressBarInputRef = useRef<HTMLInputElement | null>(null)
  const imageRef = useRef<HTMLImageElement | null>(null)
  const keyboardProxyRef = useRef<HTMLTextAreaElement | null>(null)
  const remoteViewportRef = useRef<HTMLDivElement | null>(null)
  const guestFocus = useElementGuestFocus(keyboardProxyRef, remoteViewportRef)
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
    pageDriver,
    pagePointer,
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
  const mobileDriver = pageDriver?.driver?.kind === 'mobile' ? pageDriver : null
  const inputBlocked = mobileDriver !== null
  useEffect(() => {
    if (inputBlocked) {
      clearPendingRemoteInput()
    }
  }, [clearPendingRemoteInput, inputBlocked])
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
    if (stagedPage || inputBlocked) {
      return
    }
    const deferredUrl = consumeBrowserPageDeferredNavigation(browserTab.id)
    if (deferredUrl) {
      navigateToUrl(deferredUrl)
    }
  }, [browserTab.id, inputBlocked, navigateToUrl, stagedPage])

  const find = useRemoteBrowserPageFind({
    ...remotePageTarget,
    runtimeEnvironmentId,
    active: isActive && !inputBlocked,
    url: browserTab.url,
    loading: browserTab.loading,
    remotePageId:
      remotePageHandle?.environmentId === runtimeEnvironmentId
        ? remotePageHandle.remotePageId
        : null,
    setPaneNotice
  })

  useRemoteBrowserPageChromeChords({
    chromeShortcutScope: inputBlocked ? 'inactive' : chromeShortcutScope,
    workspaceId,
    supportsHardReload: supportsLoadControls,
    openFind: find.open,
    runRemoteNavigation,
    setPaneNotice
  })
  useRemoteBrowserPagePointerHistory({
    isActive: isActive && !inputBlocked,
    remoteViewportRef,
    runRemoteNavigation
  })

  // Transfer focus only if the viewport was focused before its keyboard proxy mounted.
  const hasStreamFrame = frameUrl !== null
  useEffect(() => {
    if (!hasStreamFrame || inputBlocked || document.activeElement !== remoteViewportRef.current) {
      return
    }
    keyboardProxyRef.current?.focus({ preventScroll: true })
  }, [hasStreamFrame, inputBlocked])

  const { reconnectRemoteStream } = useRemoteBrowserPageStream({
    activeRuntimeEnvironmentId,
    browserPageId: browserTab.id,
    viewportPresetId: browserTab.viewportPresetId,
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

  const siteDisplay = useRemoteBrowserSiteDisplay({
    ...remotePageTarget,
    browserPageId: browserTab.id,
    url: browserTab.url,
    runtimeEnvironmentId,
    streaming: streamStatus.kind === 'live' && !inputBlocked,
    remoteCssViewportSizeRef,
    enqueueRemoteInput,
    setPaneNotice
  })
  const externalUrl = resolveRemoteFailureExternalUrl(browserTab.url)
  const openExternal = (url: string): void =>
    openPageInSystemBrowser(url, { worktreeId, runtimeEnvironmentId })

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
    busy: busy || inputBlocked,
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
    handleRemoteScreenshotPaste,
    handleRemoteTextInput,
    sendRemoteKeyboardInput,
    runRemoteEditCommand,
    selectPopup
  } = useRemoteBrowserPageInput({
    ...remotePageTarget,
    busy: busy || inputBlocked || !isActive,
    pickerAvailable,
    pagePointerOwned,
    multiPickAvailable: grabV2,
    inputQueue,
    imageRef,
    keyboardProxyRef,
    remoteViewportRef,
    remoteCssViewportSizeRef,
    remoteViewportSizeRef,
    frameMetadata,
    readPageUrl: () =>
      useAppStore
        .getState()
        .browserPagesByWorkspace[workspaceId]?.find((page) => page.id === browserTab.id)?.url,
    enqueueRemoteInput,
    scheduleRemoteTabInfoRefresh,
    setPaneNotice
  })

  const { attachFileDrop, onWorkspaceFileDragOver, onWorkspaceFileDrop } =
    useRemoteBrowserPageFileDrop({
      remoteViewportRef,
      runtimeEnvironmentId,
      browserPageId: browserTab.id,
      pageUrl: browserTab.url,
      subscriptionId: pageDriver?.subscriptionId,
      canDropFiles: isActive && streamStatus.kind === 'live' && !inputBlocked && !busy,
      runtimeTarget,
      lifecycle,
      getRemoteImagePoint
    })

  useRemoteBrowserPageWheel({
    ...remotePageTarget,
    busy: busy || inputBlocked,
    imageRef,
    remoteViewportRef,
    frameUrl,
    getRemoteImagePoint,
    inputQueue,
    scheduleRemoteTabInfoRefresh,
    requestZoom: siteDisplay.zoom ?? undefined,
    setPaneNotice
  })

  const { contextMenu, dismissContextMenu, handleRemoteContextMenu, hostActions } =
    useRemoteBrowserPageContextMenu({
      ...remotePageTarget,
      busy: busy || inputBlocked,
      pagePointerOwned,
      browserTabUrl: browserTab.url,
      imageRef,
      keyboardProxyRef,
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
      data-browser-page-pane-id={browserTab.id}
      data-browser-page-zoom-unavailable={siteDisplay.zoom === null ? '' : undefined}
      className="relative flex h-full min-h-0 flex-1 flex-col bg-background"
    >
      {contextMenu && !inputBlocked ? (
        <RemoteBrowserPageContextMenu
          contextMenu={contextMenu}
          onDismiss={dismissContextMenu}
          history={{
            canGoBack: !supportsHistoryState || browserTab.canGoBack,
            canGoForward: !supportsHistoryState || browserTab.canGoForward
          }}
          actions={{
            ...hostActions,
            edit: runRemoteEditCommand,
            openInNewTab: (url, activate) => {
              const sourceUnifiedTab = resolveBrowserSourceUnifiedTab(
                useAppStore.getState(),
                browserTab.id,
                worktreeId
              )
              void openWorkspaceBrowserTab({
                workspaceId: worktreeId,
                url,
                ...(sourceUnifiedTab ? { afterTabId: sourceUnifiedTab.id } : {}),
                focusOnCreate: activate,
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
            },
            openExternal,
            goBack: () => void runRemoteNavigation('browser.back'),
            goForward: () => void runRemoteNavigation('browser.forward'),
            reload: () => void runRemoteNavigation('browser.reload')
          }}
        />
      ) : null}
      <div inert={inputBlocked}>
        <RemoteBrowserPageToolbar
          worktreeId={worktreeId}
          browserPageId={browserTab.id}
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
          viewportPresetId={browserTab.viewportPresetId ?? null}
          onApplyViewportPreset={(presetId) =>
            useAppStore.getState().setBrowserPageViewportPreset(browserTab.id, presetId)
          }
          siteDisplay={siteDisplay.display}
          onZoomPage={siteDisplay.zoom ?? undefined}
          onSetSiteColorScheme={siteDisplay.setColorScheme ?? undefined}
          onOpenExternal={externalUrl ? () => openExternal(externalUrl) : null}
          onFind={find.open}
          canGoBack={!supportsHistoryState || browserTab.canGoBack}
          canGoForward={!supportsHistoryState || browserTab.canGoForward}
          onStop={supportsLoadControls ? () => void runRemoteNavigation('browser.stop') : undefined}
          onHardReload={
            supportsLoadControls ? () => void runRemoteNavigation('browser.hardReload') : undefined
          }
          onBack={() => void runRemoteNavigation('browser.back')}
          onForward={() => void runRemoteNavigation('browser.forward')}
          onReload={() => void runRemoteNavigation('browser.reload')}
        />
      </div>
      {annotateBanner}
      <RemoteBrowserPageViewport
        remoteViewportRef={remoteViewportRef}
        attachFileDrop={attachFileDrop}
        onWorkspaceFileDragOver={onWorkspaceFileDragOver}
        onWorkspaceFileDrop={onWorkspaceFileDrop}
        imageRef={imageRef}
        keyboardProxyRef={keyboardProxyRef}
        feedbackBadgeRef={siteDisplay.feedbackBadgeRef}
        inputBlocked={inputBlocked}
        pagePointer={pagePointer}
        driverOverlay={
          mobileDriver ? (
            <BrowserMobileDriverOverlay
              driver={mobileDriver.driver}
              onTakeBack={async () => {
                const target = runtimeTarget()
                const browserPageId = lifecycle.tokens.remotePage
                if (!target || !browserPageId) {
                  throw new Error('The page is not connected.')
                }
                const result = await callRuntimeRpc<{ reclaimed: boolean }>(
                  target,
                  'browser.screencast.reclaimForDesktop',
                  { browserPageId, subscriptionId: mobileDriver.subscriptionId },
                  { timeoutMs: 15_000, suppressFeatureInteraction: true }
                )
                if (!result.reclaimed) {
                  throw new Error('The host no longer recognizes this viewer.')
                }
              }}
            />
          ) : null
        }
        findOverlay={
          <BrowserFind
            browserPageId={browserTab.id}
            isOpen={find.isOpen}
            onClose={find.close}
            webviewRef={find.findTargetRef}
          />
        }
        selectPopup={selectPopup}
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
        handleRemoteScreenshotKeyDown={(event) => {
          if (
            event.key === 'Escape' &&
            !event.nativeEvent.isComposing &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            !event.shiftKey
          ) {
            find.close()
          }
          handleRemoteScreenshotKeyDown(event)
        }}
        handleRemoteScreenshotPaste={handleRemoteScreenshotPaste}
        handleRemoteTextInput={handleRemoteTextInput}
        sendRemoteKeyboardInput={sendRemoteKeyboardInput}
        handleRemotePointerMove={handleRemotePointerMove}
        annotateOverlays={annotateOverlays}
        palette={palette}
        drawControls={drawControls}
      />
    </div>
  )
}
