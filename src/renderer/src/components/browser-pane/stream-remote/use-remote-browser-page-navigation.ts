import { useCallback, useEffect, useRef } from 'react'
import { useAppStore } from '@/store'
import {
  browserNavigationLeavesFaviconOrigin,
  remoteTabFaviconUrl
} from '../../../../../shared/browser-favicon-url'
import { redactKagiSessionToken } from '../../../../../shared/browser-url'
import { normalizeBrowserHistoryUrl } from '../../../../../shared/workspace-session-browser-history'
import { resolveBrowserAddressBarSubmission } from '../navigate/browser-address-bar-navigation'
import { routeWorkspaceDocAddressSubmission } from '../navigate/workspace-doc-address-submission'
import { deferBrowserPageNavigation } from '../navigate/browser-page-deferred-navigation'
import type {
  BrowserBackResult,
  BrowserGotoResult,
  BrowserReloadResult,
  BrowserTabInfo
} from '../../../../../shared/runtime-types'
import type { BrowserPage as BrowserPageState } from '../../../../../shared/browser-workspace-types'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { isRemoteBrowserPageMissingError } from './remote-browser-stream-errors'
import type { RemoteBrowserOperationToken } from './remote-browser-stream-tokens'
import type { RemoteBrowserStreamLifecycle } from './remote-browser-stream-lifecycle'
import type { BrowserPageUrlSetter, BrowserTabPageState } from '../describe-page/browser-page-types'
import { getBrowserDisplayTitle, toDisplayUrl } from '../describe-page/browser-page-url-display'
import type {
  RemoteBrowserPaneNotice,
  RemoteBrowserRuntimeTarget
} from './remote-browser-page-input-model'

type RemoteNavigationMethod =
  | 'browser.goto'
  | 'browser.back'
  | 'browser.forward'
  | 'browser.reload'
  | 'browser.hardReload'
  | 'browser.stop'

export function useRemoteBrowserPageNavigation({
  browserTab,
  stagedPage,
  addressBarValue,
  setAddressBarValueFromPage,
  lifecycle,
  runtimeWorktree,
  runtimeTarget,
  createRemoteOperationToken,
  isCurrentRemoteOperationToken,
  closeMissingRemotePage,
  onSetUrl,
  onUpdatePageState,
  setPaneNotice,
  setPaneBusy
}: {
  browserTab: BrowserPageState
  /** The host has not minted this page yet, so nothing here may be sent to the runtime. */
  stagedPage: boolean
  addressBarValue: string
  setAddressBarValueFromPage: (value: string) => void
  lifecycle: RemoteBrowserStreamLifecycle
  runtimeWorktree: string
  runtimeTarget: () => RemoteBrowserRuntimeTarget | null
  createRemoteOperationToken: (remotePageId?: string | null) => RemoteBrowserOperationToken | null
  isCurrentRemoteOperationToken: (token: RemoteBrowserOperationToken) => boolean
  closeMissingRemotePage: (remotePageId?: string | null) => void
  onSetUrl: BrowserPageUrlSetter
  onUpdatePageState: (tabId: string, updates: BrowserTabPageState) => void
  setPaneNotice: (notice: RemoteBrowserPaneNotice | null) => void
  setPaneBusy: (busy: boolean) => void
}): {
  applyRemoteTabInfo: (tab: Pick<BrowserTabInfo, 'url' | 'title' | 'faviconUrl'>) => void
  scheduleRemoteTabInfoRefresh: (token: RemoteBrowserOperationToken, delayMs?: number) => void
  runRemoteNavigation: (method: RemoteNavigationMethod, url?: string) => Promise<void>
  navigateToUrl: (url: string) => void
  submitAddressBar: () => void
} {
  const addBrowserHistoryEntry = useAppStore((state) => state.addBrowserHistoryEntry)
  const lastFiledHistoryRef = useRef<{
    url: string
    title: string
    faviconUrl: string | null
  } | null>(null)
  const navigationSequenceRef = useRef(0)

  const applyRemoteTabInfo = useCallback(
    (tab: Pick<BrowserTabInfo, 'url' | 'title' | 'faviconUrl'>): void => {
      const safeUrl = redactKagiSessionToken(tab.url || 'about:blank')
      const title = getBrowserDisplayTitle(tab.title, safeUrl)
      const page = useAppStore
        .getState()
        .browserPagesByWorkspace[browserTab.workspaceId]?.find(
          (entry) => entry.id === browserTab.id
        )
      const faviconUrl = remoteTabFaviconUrl(tab.faviconUrl)
      const keepIcon =
        page?.url === safeUrl || !browserNavigationLeavesFaviconOrigin(page?.url, safeUrl)
      onSetUrl(browserTab.id, safeUrl)
      onUpdatePageState(browserTab.id, {
        title,
        loading: false,
        loadError: null,
        ...(faviconUrl || (!keepIcon && page?.faviconUrl) ? { faviconUrl } : {})
      })
      // Input refreshes reread the same tab often; only history changes should reach the store.
      const filed = lastFiledHistoryRef.current
      const url = normalizeBrowserHistoryUrl(safeUrl)
      const urlChanged = filed?.url !== url
      const historyIcon =
        faviconUrl ?? (page?.url === safeUrl ? remoteTabFaviconUrl(page.faviconUrl) : null)
      if (
        urlChanged ||
        filed?.title !== title ||
        (historyIcon && filed?.faviconUrl !== historyIcon)
      ) {
        lastFiledHistoryRef.current = {
          url,
          title,
          faviconUrl: historyIcon ?? (urlChanged ? null : (filed?.faviconUrl ?? null))
        }
        addBrowserHistoryEntry(safeUrl, title, historyIcon ?? undefined, { bump: urlChanged })
      }
      setAddressBarValueFromPage(toDisplayUrl(safeUrl))
    },
    [
      addBrowserHistoryEntry,
      browserTab.id,
      browserTab.workspaceId,
      onSetUrl,
      onUpdatePageState,
      setAddressBarValueFromPage
    ]
  )

  useEffect(() => {
    const filed = lastFiledHistoryRef.current
    const icon = remoteTabFaviconUrl(browserTab.faviconUrl)
    if (
      icon &&
      filed &&
      icon !== filed.faviconUrl &&
      filed.url === normalizeBrowserHistoryUrl(browserTab.url)
    ) {
      filed.faviconUrl = icon
      addBrowserHistoryEntry(browserTab.url, filed.title, icon, { bump: false })
    }
  }, [addBrowserHistoryEntry, browserTab.faviconUrl, browserTab.url])

  const scheduleRemoteTabInfoRefresh = useCallback(
    (token: RemoteBrowserOperationToken, delayMs = 250): void => {
      lifecycle.session.scheduleTabInfoRefresh(token, delayMs)
    },
    [lifecycle]
  )

  const runRemoteNavigation = useCallback(
    async (method: RemoteNavigationMethod, url?: string) => {
      const target = runtimeTarget()
      if (!target) {
        return
      }
      if (stagedPage) {
        // Why: the runtime has no page under this id yet, so ensureRemotePage's browser.tabShow
        // answers browser_tab_not_found — which reads as "the page is gone" and closes the tab the
        // user is typing in. A goto is parked for whichever pane owns the page once it lands;
        // history and reload have nothing to replay against a page with no history yet.
        if (method === 'browser.goto' && url) {
          deferBrowserPageNavigation(browserTab.id, url)
          onUpdatePageState(browserTab.id, { loading: true, loadError: null })
        }
        return
      }
      const operationToken = createRemoteOperationToken()
      if (!operationToken) {
        return
      }
      const sequence = ++navigationSequenceRef.current
      const pageId = await lifecycle.session.ensureRemotePage(operationToken)
      if (!pageId) {
        return
      }
      const pageToken = { ...operationToken, remotePageId: pageId }
      const isCurrent = () =>
        sequence === navigationSequenceRef.current && isCurrentRemoteOperationToken(pageToken)
      if (!isCurrent()) {
        return
      }
      const stopping = method === 'browser.stop'
      if (!stopping) {
        setPaneBusy(true)
        onUpdatePageState(browserTab.id, { loading: true })
      }
      setPaneNotice(null)
      try {
        const params = { worktree: runtimeWorktree, page: pageId }
        const options = { timeoutMs: 30_000, suppressFeatureInteraction: true }
        if (stopping) {
          await callRuntimeRpc(target, 'browser.stop', params, options)
          if (isCurrent()) {
            onUpdatePageState(browserTab.id, { loading: false })
          }
          return
        }
        const result = await callRuntimeRpc<
          BrowserGotoResult | BrowserBackResult | BrowserReloadResult
        >(
          target,
          method === 'browser.hardReload' ? 'browser.reload' : method,
          method === 'browser.goto'
            ? { ...params, url: url ?? 'about:blank' }
            : method === 'browser.hardReload'
              ? { ...params, ignoreCache: true }
              : params,
          options
        )
        if (isCurrent()) {
          applyRemoteTabInfo(result)
        }
      } catch (error) {
        if (!isCurrent()) {
          return
        }
        if (isRemoteBrowserPageMissingError(error)) {
          closeMissingRemotePage(pageId)
          return
        }
        const message = error instanceof Error ? error.message : 'Remote browser command failed.'
        setPaneNotice({ kind: 'consequence', text: message })
        if (stopping) {
          return
        }
        // Why: goto results carry no load error, but the rejection keeps Electron's "ERR_NAME (-code)" text.
        const netError = /\b(ERR_[A-Z_]+) \((-\d+)\)/.exec(message)
        onUpdatePageState(browserTab.id, {
          loading: false,
          // Why: validatedUrl is persisted, so redact the Kagi session token like the main-process failure path does.
          loadError: {
            code: netError ? Number(netError[2]) : 0,
            description: netError ? netError[1] : message,
            validatedUrl: redactKagiSessionToken(url ?? browserTab.url)
          }
        })
      } finally {
        if (isCurrent()) {
          setPaneBusy(false)
        }
      }
    },
    [
      applyRemoteTabInfo,
      browserTab.id,
      browserTab.url,
      createRemoteOperationToken,
      lifecycle,
      closeMissingRemotePage,
      isCurrentRemoteOperationToken,
      onUpdatePageState,
      runtimeTarget,
      runtimeWorktree,
      setPaneBusy,
      setPaneNotice,
      stagedPage
    ]
  )

  const navigateToUrl = useCallback(
    (url: string): void => {
      void runRemoteNavigation('browser.goto', url)
    },
    [runRemoteNavigation]
  )

  const submitAddressBar = (): void => {
    // A typed workspace path converts this page to its client-local document preview instead of
    // navigating the remote guest — a runtime-owned tab is where a paired reader actually types.
    const consumedAsWorkspaceDoc = routeWorkspaceDocAddressSubmission({
      worktreeId: browserTab.worktreeId,
      pageId: browserTab.id,
      value: addressBarValue,
      onLoadError: (loadError) => {
        setPaneNotice({ kind: 'direct', text: loadError.description })
        onUpdatePageState(browserTab.id, { loadError })
      }
    })
    if (consumedAsWorkspaceDoc) {
      return
    }
    const submission = resolveBrowserAddressBarSubmission(addressBarValue, { allowFileUrls: false })
    if (submission.status === 'invalid') {
      // 'direct': the only response to what the user just typed. With an empty address bar no
      // load-error overlay renders either, so outranking this would make Enter do nothing visible.
      setPaneNotice({ kind: 'direct', text: submission.loadError.description })
      onUpdatePageState(browserTab.id, { loadError: submission.loadError })
      return
    }
    navigateToUrl(submission.url)
  }

  return {
    applyRemoteTabInfo,
    scheduleRemoteTabInfoRefresh,
    runRemoteNavigation,
    navigateToUrl,
    submitAddressBar
  }
}
