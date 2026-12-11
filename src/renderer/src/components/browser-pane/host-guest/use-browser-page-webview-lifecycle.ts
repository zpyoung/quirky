import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type DragEvent,
  type MutableRefObject,
  type RefObject,
  type SetStateAction
} from 'react'
import { useAppStore } from '@/store'
import type {
  BrowserLoadError,
  BrowserViewportPresetId
} from '../../../../../shared/browser-workspace-types'
import { getBrowserDisplayTitle } from '../describe-page/browser-page-url-display'
import type { BrowserGuestAnnotationViewportBridge } from '../annotate/use-browser-guest-annotation-viewport'
import { attachBrowserPageWebview } from './attach-browser-page-webview'
import { setBrowserPageWebviewInputLock } from './browser-page-webview'
import { setBrowserGuestVisible } from './browser-guest-activity'
import { replacePersistentWebview, webviewRegistry } from './webview-registry'
import type {
  BrowserPageRecoveryNavigationValidation,
  BrowserPageUrlSetter,
  BrowserTabPageState
} from '../describe-page/browser-page-types'

export function useBrowserPageWebviewLifecycle({
  browserTabId,
  browserTabUrl,
  browserTabLoading,
  browserTabLoadError,
  workspaceId,
  worktreeId,
  sessionProfileId,
  webviewPartition,
  isActive,
  isPaintable,
  slotViewport,
  viewportPresetId,
  addressBarInputRef,
  addressBarValueRef,
  browserTabUrlRef,
  keepAddressBarFocusRef,
  handleInternalFileDragOverRef,
  handleInternalFileDropRef,
  dismissAddressBarSuggestionsRef,
  onUpdatePageState,
  onSetUrl,
  setAddressBarValue,
  annotationViewportBridge,
  setFindOpen,
  focusAddressBarNow,
  focusWebviewNow,
  inputLocked,
  faviconUrl,
  webviewRef,
  lastKnownWebviewUrlRef,
  recoveryNavigationValidationRef,
  activeLoadFailureRef,
  retryGuestRecoveryRef,
  onUpdatePageStateRef,
  onSetUrlRef
}: {
  browserTabId: string
  browserTabUrl: string
  browserTabLoading: boolean
  browserTabLoadError: BrowserLoadError | null
  workspaceId: string
  worktreeId: string
  sessionProfileId: string | null
  webviewPartition: string | null
  isActive: boolean
  isPaintable: boolean
  slotViewport: HTMLDivElement | null
  viewportPresetId: BrowserViewportPresetId | null
  addressBarInputRef: RefObject<HTMLInputElement | null>
  addressBarValueRef: MutableRefObject<string>
  browserTabUrlRef: MutableRefObject<string>
  keepAddressBarFocusRef: MutableRefObject<boolean>
  handleInternalFileDragOverRef: MutableRefObject<(event: DragEvent<HTMLDivElement>) => void>
  handleInternalFileDropRef: MutableRefObject<(event: DragEvent<HTMLDivElement>) => void>
  dismissAddressBarSuggestionsRef: MutableRefObject<(() => void) | null>
  onUpdatePageState: (tabId: string, updates: BrowserTabPageState) => void
  onSetUrl: BrowserPageUrlSetter
  setAddressBarValue: Dispatch<SetStateAction<string>>
  annotationViewportBridge: BrowserGuestAnnotationViewportBridge
  setFindOpen: Dispatch<SetStateAction<boolean>>
  focusAddressBarNow: () => boolean
  focusWebviewNow: () => boolean
  inputLocked: boolean
  faviconUrl: string | null
  webviewRef: MutableRefObject<Electron.WebviewTag | null>
  lastKnownWebviewUrlRef: MutableRefObject<string | null>
  recoveryNavigationValidationRef: MutableRefObject<BrowserPageRecoveryNavigationValidation | null>
  activeLoadFailureRef: MutableRefObject<BrowserLoadError | null>
  retryGuestRecoveryRef: MutableRefObject<() => void>
  onUpdatePageStateRef: MutableRefObject<(tabId: string, updates: BrowserTabPageState) => void>
  onSetUrlRef: MutableRefObject<BrowserPageUrlSetter>
}): void {
  const [guestRecoveryGeneration, setGuestRecoveryGeneration] = useState(0)
  const guestRecoveryPendingRef = useRef(false)
  const validateVisibleGuestRegistrationRef = useRef<() => void>(() => {})
  const wasPaintableForGuestValidationRef = useRef(isPaintable)
  const browserTabLoadingRef = useRef(browserTabLoading)
  const inputLockedRef = useRef(inputLocked)
  const faviconUrlRef = useRef<string | null>(faviconUrl)
  const initialBrowserUrlRef = useRef(browserTabUrl)
  // Why: CDP viewport emulation doesn't survive renderer process swaps, so reapply the preset from this ref on every dom-ready.
  const viewportPresetIdRef = useRef(viewportPresetId)
  const addBrowserHistoryEntry = useAppStore((s) => s.addBrowserHistoryEntry)
  const addBrowserHistoryEntryRef = useRef(addBrowserHistoryEntry)
  const createBrowserTab = useAppStore((s) => s.createBrowserTab)
  const isPaintableRef = useRef(isPaintable)
  useLayoutEffect(() => {
    browserTabLoadingRef.current = browserTabLoading
    inputLockedRef.current = inputLocked
    viewportPresetIdRef.current = viewportPresetId
    isPaintableRef.current = isPaintable
  }, [browserTabLoading, inputLocked, isPaintable, viewportPresetId])

  useLayoutEffect(() => {
    const webview = webviewRef.current
    if (webview) {
      setBrowserPageWebviewInputLock(webview, inputLocked)
    }
  }, [inputLocked, webviewRef])

  useEffect(() => {
    initialBrowserUrlRef.current = browserTabUrl
  }, [browserTabId, browserTabUrl])

  useEffect(() => {
    browserTabUrlRef.current = browserTabUrl
  }, [browserTabUrl, browserTabUrlRef])

  useEffect(() => {
    activeLoadFailureRef.current = browserTabLoadError
  }, [activeLoadFailureRef, browserTabLoadError])

  useEffect(() => {
    onUpdatePageStateRef.current = onUpdatePageState
    onSetUrlRef.current = onSetUrl
    addBrowserHistoryEntryRef.current = addBrowserHistoryEntry
  }, [onSetUrl, onUpdatePageState, addBrowserHistoryEntry, onSetUrlRef, onUpdatePageStateRef])

  const syncNavigationState = useCallback(
    (webview: Electron.WebviewTag): void => {
      try {
        // Parked panes miss guest events; only reconcile isLoading when the store already knows
        // a navigation is active so an attach-time transient cannot flash a loading indicator.
        const loading = browserTabLoadingRef.current ? webview.isLoading() : undefined
        onUpdatePageStateRef.current(browserTabId, {
          title: getBrowserDisplayTitle(
            webview.getTitle(),
            webview.getURL() || browserTabUrlRef.current
          ),
          ...(loading === undefined ? {} : { loading }),
          canGoBack: webview.canGoBack(),
          canGoForward: webview.canGoForward()
        })
      } catch {
        // Why: these getters only exist after the guest fully attaches; ignore the transient failure during attach.
      }
    },
    [browserTabId, browserTabUrlRef, onUpdatePageStateRef]
  )
  // Why: browserTab.url excluded from deps (changes every navigation → would destroy/recreate the webview); URL logic reads browserTabUrlRef.
  useEffect(() => {
    const priorGuest = webviewRegistry.get(browserTabId)
    if (priorGuest && priorGuest.getAttribute('partition') !== webviewPartition) {
      void replacePersistentWebview(browserTabId, { preserveViewport: true })
    }
    if (!webviewPartition) {
      return
    }
    const attach = (): (() => void) | undefined =>
      attachBrowserPageWebview({
        browserTabId,
        browserTabUrl: browserTabUrlRef.current,
        workspaceId,
        worktreeId,
        sessionProfileId,
        webviewPartition,
        isActive,
        isPaintable,
        inputLockedRef,
        webviewRef,
        handleInternalFileDragOverRef,
        handleInternalFileDropRef,
        dismissAddressBarSuggestionsRef,
        isPaintableRef,
        guestRecoveryPendingRef,
        browserTabUrlRef,
        addressBarValueRef,
        activeLoadFailureRef,
        recoveryNavigationValidationRef,
        keepAddressBarFocusRef,
        viewportPresetIdRef,
        onUpdatePageStateRef,
        setGuestRecoveryGeneration,
        focusAddressBarNow,
        syncNavigationState,
        annotationViewportBridge,
        faviconUrlRef,
        addressBarInputRef,
        lastKnownWebviewUrlRef,
        onSetUrlRef,
        setAddressBarValue,
        addBrowserHistoryEntryRef,
        initialBrowserUrlRef,
        validateVisibleGuestRegistrationRef,
        retryGuestRecoveryRef,
        setFindOpen
      })
    const request = window.api?.browser?.extensions
    if (!request) {
      return attach()
    }
    // The first page must not outrun the installed content scripts for its profile.
    let cancelled = false
    let detach: (() => void) | undefined
    const ready = (): void => {
      if (!cancelled) {
        detach = attach()
      }
    }
    void request({ kind: 'prepareProfile', partition: webviewPartition }).then(ready, ready)
    return () => {
      cancelled = true
      detach?.()
    }
    // Why: wire listeners once per tab identity. browserTab.url is excluded (re-running would detach/reattach and cancel navigations; callbacks use refs).
    // webviewPartition IS included: Electron can't change a webview's partition after creation, so a profile switch must recreate it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    browserTabId,
    guestRecoveryGeneration,
    workspaceId,
    slotViewport,
    webviewPartition,
    sessionProfileId,
    worktreeId,
    createBrowserTab,
    focusAddressBarNow,
    focusWebviewNow,
    syncNavigationState,
    annotationViewportBridge
  ])

  // Main frees guests that stay hidden; a pane that leaves the tree reads as hidden.
  useLayoutEffect(() => {
    setBrowserGuestVisible(browserTabId, isPaintable)
  }, [browserTabId, isPaintable])
  useEffect(() => () => setBrowserGuestVisible(browserTabId, false), [browserTabId])

  useEffect(() => {
    if (isActive) {
      // Creation and restore can select this pane without calling the store's tab-switch action.
      void window.api?.browser
        ?.notifyActiveTabChanged?.({ browserPageId: browserTabId })
        .catch(() => {})
    }
  }, [browserTabId, isActive])

  useEffect(() => {
    const becamePaintable = isPaintable && !wasPaintableForGuestValidationRef.current
    wasPaintableForGuestValidationRef.current = isPaintable
    if (becamePaintable) {
      validateVisibleGuestRegistrationRef.current()
    }
  }, [isPaintable])
}
