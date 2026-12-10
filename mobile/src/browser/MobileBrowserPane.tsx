/* oxlint-disable react-doctor/no-adjust-state-on-prop-change -- Why: mobile browser state mirrors a remote desktop screencast session and CDP dialogs, which are external systems that cannot be derived during render. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppState, type View } from 'react-native'
import type { RpcClient } from '../transport/rpc-client'
import type { BrowserScreencastFrameMetadata } from '../transport/browser-screencast-protocol'
import type { MobileBrowserViewMode } from './browser-screencast-request'
import type { BrowserPointerModifier } from './MobileBrowserPointerModifiers'
import { useOptionalHostProtocolGates } from '../components/host-protocol-gates-context'
import {
  BROWSER_CERTIFICATE_TRUST_RUNTIME_CAPABILITY,
  BROWSER_STREAMED_PAGE_PROMPTS_RUNTIME_CAPABILITY
} from '../../../src/shared/browser-runtime-capabilities'
import type {
  BrowserCertificateFailure,
  BrowserLoadError
} from '../../../src/shared/browser-workspace-types'
import {
  getInitialMobileBrowserViewMode,
  saveMobileBrowserViewMode
} from './mobile-browser-view-mode-state'
import type { BrowserTouchLayout, BrowserZoomState } from './browser-touch-geometry'
import {
  clearCachedBrowserFramesForWorktree,
  makeBrowserFrameCacheKey,
  peekCachedBrowserFrame,
  type PinchGesture
} from './mobile-browser-frame-state'
import { displayBrowserUrl, normalizeBrowserUrl } from './browser-url'
import type { BrowserDialogState } from './mobile-browser-stream-events'
import {
  browserCertificateProceed,
  browserGoBack,
  browserGoForward,
  browserNavigate,
  browserReload,
  browserStop
} from './mobile-browser-command-operations'
import { resolveMobileBrowserAddressSync } from './mobile-browser-address-sync'
import { MobileBrowserPaneView } from './MobileBrowserPaneView'
import { useMobileBrowserInteractions } from './use-mobile-browser-interactions'
import { useMobileBrowserStream } from './use-mobile-browser-stream'
import { useBrowserBinaryScreencastGrant } from './use-browser-binary-screencast-grant'
import { useMobileBrowserPagePrompts } from './use-mobile-browser-page-prompts'
import type { RuntimeMobileSessionBrowserClientHost } from '../../../src/shared/runtime-mobile-session-tab-contracts'

export type MobileBrowserTab = {
  type: 'browser'
  id: string
  title: string
  browserWorkspaceId: string
  browserPageId: string | null
  clientHost?: RuntimeMobileSessionBrowserClientHost
  url: string
  loading: boolean
  loadError?: BrowserLoadError | null
  canGoBack: boolean
  canGoForward: boolean
  isActive: boolean
  certificateFailure?: BrowserCertificateFailure | null
}

type MobileBrowserPaneProps = {
  client: RpcClient | null
  worktreeId: string
  tab: MobileBrowserTab
  screencastSupported: boolean | null
  loadControlsSupported?: boolean
  keyboardLift: number
  bottomInset: number
  onToast: (message: string, durationMs?: number) => void
}

type PanGesture = {
  x: number
  y: number
  offsetX: number
  offsetY: number
}

const DEFAULT_ZOOM: BrowserZoomState = { scale: 1, offsetX: 0, offsetY: 0 }

export function MobileBrowserPane({
  client,
  worktreeId,
  tab,
  screencastSupported,
  loadControlsSupported = false,
  keyboardLift,
  bottomInset,
  onToast
}: MobileBrowserPaneProps) {
  const hostGates = useOptionalHostProtocolGates()
  const certificateTrustSupported =
    hostGates?.hostCapabilities.includes(BROWSER_CERTIFICATE_TRUST_RUNTIME_CAPABILITY) === true
  const pagePromptsSupported =
    hostGates?.hostCapabilities.includes(BROWSER_STREAMED_PAGE_PROMPTS_RUNTIME_CAPABILITY) === true
  const [browserViewMode, setBrowserViewMode] = useState<MobileBrowserViewMode>(() =>
    getInitialMobileBrowserViewMode(worktreeId, tab.browserPageId, tab.url)
  )
  const cacheKey = makeBrowserFrameCacheKey(worktreeId, tab.browserPageId, browserViewMode)
  const cachedInitialFrame = peekCachedBrowserFrame(cacheKey)
  const [addressValue, setAddressValue] = useState(displayBrowserUrl(tab.url))
  const [addressFocused, setAddressFocused] = useState(false)
  const [addressSyncState, setAddressSyncState] = useState({
    focused: false,
    url: tab.url
  })
  const [keyboardValue, setKeyboardValue] = useState('')
  const [frameMetadata, setFrameMetadata] = useState<BrowserScreencastFrameMetadata | null>(
    cachedInitialFrame?.metadata ?? null
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<BrowserDialogState | null>(null)
  const [pointerModifiers, setPointerModifiers] = useState<BrowserPointerModifier[]>([])
  const [zoom, setZoom] = useState<BrowserZoomState>(DEFAULT_ZOOM)
  const [layout, setLayout] = useState<BrowserTouchLayout | null>(null)
  // Why: a new id per return, so a leave and return that React batches into one render still restart the stream.
  const [foregroundVisit, setForegroundVisit] = useState<number | null>(
    AppState.currentState === 'active' ? 0 : null
  )
  const foregroundVisitCountRef = useRef(0)
  const streamGenerationRef = useRef(0)
  const layoutRef = useRef<BrowserTouchLayout | null>(null)
  const frameMetadataRef = useRef<BrowserScreencastFrameMetadata | null>(
    cachedInitialFrame?.metadata ?? null
  )
  const busyRef = useRef(false)
  const dialogRef = useRef<BrowserDialogState | null>(null)
  const lastStreamCacheKeyRef = useRef<string | null>(cacheKey)
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const startPointRef = useRef<{ x: number; y: number; t: number } | null>(null)
  const scrollingRef = useRef(false)
  const zoomRef = useRef<BrowserZoomState>(DEFAULT_ZOOM)
  const pinchRef = useRef<PinchGesture | null>(null)
  const panRef = useRef<PanGesture | null>(null)
  const lastZoomResetUrlRef = useRef(tab.url || 'about:blank')
  const {
    prompt,
    handlePromptEvent: handlePagePromptEvent,
    clearPrompts,
    answerPrompt,
    promptQueueRef
  } = useMobileBrowserPagePrompts(client, onToast)
  const inputBlocked = dialog !== null || prompt !== null

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }
  }, [])

  const setRootViewRef = useCallback(
    (node: View | null) => {
      // Why: long-press right-click timers belong to this responder surface;
      // clearing from ref cleanup preserves the same unmount boundary.
      if (node === null) {
        clearLongPressTimer()
      }
    },
    [clearLongPressTimer]
  )

  const resetBrowserZoomState = useCallback(() => {
    clearLongPressTimer()
    pinchRef.current = null
    panRef.current = null
    scrollingRef.current = false
    startPointRef.current = null
    zoomRef.current = DEFAULT_ZOOM
    setZoom(DEFAULT_ZOOM)
  }, [clearLongPressTimer])

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') {
        clearCachedBrowserFramesForWorktree(worktreeId)
        setForegroundVisit(null)
        return
      }
      foregroundVisitCountRef.current += 1
      setForegroundVisit(foregroundVisitCountRef.current)
    })
    return () => {
      subscription.remove()
    }
  }, [worktreeId])

  const addressSync = resolveMobileBrowserAddressSync(addressSyncState, {
    focused: addressFocused,
    url: tab.url
  })
  if (addressSync.nextState !== addressSyncState) {
    setAddressSyncState(addressSync.nextState)
    if (addressSync.shouldSyncValue) {
      // Why: keep browser stream/goto address updates intact, but avoid a
      // stale post-blur paint when the tab URL is the source of truth.
      setAddressValue(displayBrowserUrl(tab.url))
    }
  }

  useLayoutEffect(() => {
    // Why: gesture and stream handlers need committed values before passive
    // Effects flush, without leaking refs from an uncommitted render.
    frameMetadataRef.current = frameMetadata
    layoutRef.current = layout
    dialogRef.current = dialog
    zoomRef.current = zoom
  }, [dialog, frameMetadata, layout, zoom])

  useEffect(() => {
    lastZoomResetUrlRef.current = tab.url || 'about:blank'
    resetBrowserZoomState()
  }, [resetBrowserZoomState, tab.browserPageId, tab.url])

  useEffect(() => {
    setBrowserViewMode(getInitialMobileBrowserViewMode(worktreeId, tab.browserPageId, tab.url))
  }, [tab.browserPageId, tab.url, worktreeId])

  const binaryScreencastGranted = useBrowserBinaryScreencastGrant()

  const {
    frameGeometry,
    frameLayers,
    pageParams,
    reconnectStream,
    renderedFrameSource,
    sendBrowserRequest,
    streamStopped
  } = useMobileBrowserStream({
    binaryScreencastGranted,
    browserViewMode,
    busyRef,
    cacheKey,
    client,
    clearPagePrompts: clearPrompts,
    frameMetadata,
    frameMetadataRef,
    foregroundVisit,
    handlePagePromptEvent,
    initialFrameUri: cachedInitialFrame?.uri ?? null,
    lastStreamCacheKeyRef,
    lastZoomResetUrlRef,
    layout,
    resetBrowserZoomState,
    pagePromptsSupported,
    screencastSupported,
    setAddressValue,
    setBusy,
    setDialog,
    setError,
    setFrameMetadata,
    setZoom,
    streamGenerationRef,
    tab,
    worktreeId,
    zoomRef
  })

  const isInputBlocked = useCallback(
    () => streamStopped || dialogRef.current !== null || promptQueueRef.current.length > 0,
    [promptQueueRef, streamStopped]
  )

  const navigateToAddress = useCallback(async () => {
    const url = normalizeBrowserUrl(addressValue)
    if (!url) {
      setError('Enter a valid URL.')
      return
    }
    const settled = await sendBrowserRequest(
      async (rpc, page, options) =>
        browserNavigate.interpret(await browserNavigate.request(rpc, { ...page, url }, options)),
      { showBusy: true, timeoutMs: 30_000 }
    )
    if (settled?.url !== undefined) {
      setAddressValue(displayBrowserUrl(settled.url))
      lastZoomResetUrlRef.current = settled.url
      resetBrowserZoomState()
    }
  }, [addressValue, resetBrowserZoomState, sendBrowserRequest])

  const {
    inputQueue,
    panResponder,
    sendDialogCommand,
    sendKeyboardText,
    sendKeypress,
    sendLiveInput,
    togglePointerModifier
  } = useMobileBrowserInteractions({
    clearLongPressTimer,
    client,
    inputBlocked: inputBlocked || streamStopped,
    isInputBlocked,
    frameGeometry,
    frameMetadataRef,
    keyboardValue,
    layoutRef,
    longPressTimerRef,
    onToast,
    pageParams,
    panRef,
    pinchRef,
    pointerModifiers,
    sendBrowserRequest,
    scrollingRef,
    startPointRef,
    setDialog,
    setError,
    setKeyboardValue,
    setPointerModifiers,
    setZoom,
    zoomRef
  })

  const controlsDisabled =
    inputBlocked || !client || !tab.browserPageId || screencastSupported !== true
  const stopPage = useCallback(() => {
    void sendBrowserRequest(async (rpc, page, options) =>
      browserStop.interpret(await browserStop.request(rpc, page, options))
    )
  }, [sendBrowserRequest])
  const goBack = useCallback(async () => {
    if (controlsDisabled || !tab.canGoBack) {
      return
    }
    await sendBrowserRequest(
      async (rpc, page, options) =>
        browserGoBack.interpret(await browserGoBack.request(rpc, page, options)),
      { suppressError: true }
    )
  }, [controlsDisabled, sendBrowserRequest, tab.canGoBack])
  const goForward = useCallback(async () => {
    if (controlsDisabled || !tab.canGoForward) {
      return
    }
    await sendBrowserRequest(
      async (rpc, page, options) =>
        browserGoForward.interpret(await browserGoForward.request(rpc, page, options)),
      { suppressError: true }
    )
  }, [controlsDisabled, sendBrowserRequest, tab.canGoForward])
  const reloadPage = useCallback(async () => {
    if (controlsDisabled) {
      return
    }
    await sendBrowserRequest(
      async (rpc, page, options) =>
        browserReload.interpret(await browserReload.request(rpc, page, options)),
      { suppressError: true }
    )
  }, [controlsDisabled, sendBrowserRequest])

  const challenge = tab.certificateFailure
  const proceedCertificate =
    certificateTrustSupported &&
    challenge?.canProceed === true &&
    challenge.browserPageId === tab.browserPageId &&
    typeof challenge.challengeId === 'string' &&
    typeof challenge.displayHost === 'string' &&
    typeof tab.loadError?.description === 'string'
      ? async () => {
          const result = await sendBrowserRequest(
            async (rpc, page, options) =>
              browserCertificateProceed.interpret(
                await browserCertificateProceed.request(
                  rpc,
                  { ...page, challengeId: challenge.challengeId },
                  options
                )
              ),
            { showBusy: true }
          )
          if (result?.ok === false) {
            setError('This certificate warning changed. Reload the page to check it again.')
          }
        }
      : undefined

  const selectBrowserViewMode = useCallback(
    (mode: MobileBrowserViewMode) => {
      if (browserViewMode === mode) {
        return
      }
      // Why: preserve explicit page-scoped choices across normal browser pane remounts.
      saveMobileBrowserViewMode(worktreeId, tab.browserPageId, mode)
      setBrowserViewMode(mode)
      resetBrowserZoomState()
    },
    [browserViewMode, resetBrowserZoomState, tab.browserPageId, worktreeId]
  )

  return (
    <MobileBrowserPaneView
      addressFocused={addressFocused}
      addressValue={addressValue}
      bottomInset={bottomInset}
      browserViewMode={browserViewMode}
      busy={busy}
      controlsDisabled={controlsDisabled}
      dialog={dialog}
      pagePrompt={prompt}
      answerPagePrompt={answerPrompt}
      error={
        error ??
        (streamStopped
          ? null
          : proceedCertificate && typeof challenge?.displayHost === 'string'
            ? `Certificate not trusted for ${challenge.displayHost}.`
            : typeof tab.loadError?.description === 'string'
              ? tab.loadError.description
              : null)
      }
      frameGeometry={frameGeometry}
      frameLayers={frameLayers}
      goBack={goBack}
      goForward={goForward}
      inputQueue={inputQueue}
      keyboardLift={keyboardLift}
      keyboardValue={keyboardValue}
      layoutRef={layoutRef}
      navigateToAddress={navigateToAddress}
      onToast={onToast}
      panResponder={panResponder}
      pointerModifiers={pointerModifiers}
      proceedCertificate={proceedCertificate}
      reconnectStream={controlsDisabled ? undefined : reconnectStream}
      stopPage={loadControlsSupported && tab.loading ? stopPage : undefined}
      streamStopped={streamStopped}
      reloadPage={reloadPage}
      renderedFrameSource={renderedFrameSource}
      selectBrowserViewMode={selectBrowserViewMode}
      sendDialogCommand={sendDialogCommand}
      sendKeyboardText={sendKeyboardText}
      sendKeypress={sendKeypress}
      sendLiveInput={sendLiveInput}
      setAddressFocused={setAddressFocused}
      setAddressValue={setAddressValue}
      setKeyboardValue={setKeyboardValue}
      setLayout={setLayout}
      setRootViewRef={setRootViewRef}
      tab={tab}
      togglePointerModifier={togglePointerModifier}
      zoom={zoom}
    />
  )
}
