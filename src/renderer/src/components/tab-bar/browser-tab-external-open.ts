import { resolveBrowserSourceUnifiedTab } from '@/lib/browser-workspace-source-resolution'
import { resolveOwner } from '@/lib/resolve-owner'
import { resolveSshWorkspaceBrowserRouteEligibility } from '@/lib/ssh-workspace-browser-route-eligibility'
import type { ExistingLoopbackRoute } from '@/lib/server-port-forward-open'
import { getRuntimeEnvironmentRevision } from '@/runtime/runtime-environment-revision'
import { optionalRuntimeBrowserPlacementsEqual } from '@/runtime/web-session-tabs-sync/state-equality-tabs'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'
import type { BrowserPage, BrowserTab } from '../../../../shared/browser-workspace-types'
import { authorityKey } from '../../../../shared/host-authority'
import { isLoopbackBrowserUrl } from '../../../../shared/loopback-browser-url'
import type { Tab } from '../../../../shared/tab-types'
import { getOpenableExternalUrl } from '../browser-pane/describe-page/browser-page-url-display'
import { getLiveBrowserUrl } from '../browser-pane/describe-page/live-browser-url-registry'
import { openPageInSystemBrowser } from '../browser-pane/describe-page/open-page-in-system-browser'

type TabIdentity = Pick<BrowserTab, 'id' | 'worktreeId'>
export type BrowserTabExternalPage = {
  page: BrowserPage
  url: string
  wrapper: Tab
  handle?: RemoteBrowserPageHandle
  pairingRevision: number | undefined
}

export function getBrowserTabExternalPage(
  state: AppState,
  { id, worktreeId }: TabIdentity,
  unifiedTabId: string
): BrowserTabExternalPage | null {
  const tab = state.browserTabsByWorktree[worktreeId]?.find((row) => row.id === id)
  if (!tab) {
    return null
  }
  const pages = state.browserPagesByWorkspace[id]
  const page = tab.activePageId ? pages?.find((row) => row.id === tab.activePageId) : pages?.[0]
  if (!page || page.workspaceId !== id || page.worktreeId !== worktreeId || page.docLocation) {
    return null
  }
  const wrapper = resolveBrowserSourceUnifiedTab(state, page.id, worktreeId)
  if (wrapper?.id !== unifiedTabId || wrapper.entityId !== id) {
    return null
  }
  const handle = state.remoteBrowserPageHandlesByPageId[page.id]
  // A server page that took over the row does not own the former local guest's live URL.
  const rawUrl =
    (handle || page.browserRuntimeEnvironmentId != null) && handle?.placement?.kind !== 'client'
      ? page.url
      : (getLiveBrowserUrl(page.id) ?? page.url)
  const parsed = URL.parse(rawUrl)
  const url =
    parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      ? getOpenableExternalUrl(rawUrl)
      : null
  return url
    ? {
        page,
        url,
        wrapper,
        handle,
        pairingRevision: handle ? getRuntimeEnvironmentRevision(handle.environmentId) : undefined
      }
    : null
}

function isSameExternalPage(
  current: BrowserTabExternalPage | null,
  { page, url, wrapper, handle, pairingRevision }: BrowserTabExternalPage
): boolean {
  return (
    current?.page.id === page.id &&
    current.wrapper.executionHostId === wrapper.executionHostId &&
    current.wrapper.groupId === wrapper.groupId &&
    current.pairingRevision === pairingRevision &&
    current.page.browserRuntimeEnvironmentId === page.browserRuntimeEnvironmentId &&
    current.page.remoteBrowserPageId === page.remoteBrowserPageId &&
    current.url === url &&
    current.handle?.environmentId === handle?.environmentId &&
    current.handle?.remotePageId === handle?.remotePageId &&
    current.handle?.staged === handle?.staged &&
    current.handle?.restoredFromSession === handle?.restoredFromSession &&
    optionalRuntimeBrowserPlacementsEqual(current.handle?.placement, handle?.placement)
  )
}

export function openBrowserTabPageExternally(
  tab: TabIdentity,
  source: BrowserTabExternalPage
): void {
  const state = useAppStore.getState()
  const { page, url, wrapper, handle, pairingRevision } = source
  if (!isSameExternalPage(getBrowserTabExternalPage(state, tab, wrapper.id), source)) {
    return
  }
  if (!isLoopbackBrowserUrl(url)) {
    openPageInSystemBrowser(url, tab)
    return
  }

  const workspace = { workspaceId: tab.worktreeId, hostId: wrapper.executionHostId }
  const match = resolveOwner(state, workspace)
  if (match.kind !== 'resolved') {
    return
  }
  const { owner } = match
  let route: ExistingLoopbackRoute | null = null
  if (owner.endpoint.kind === 'environment') {
    const { environmentId } = owner.endpoint
    if (
      owner.at !== 'local' ||
      pairingRevision === undefined ||
      (page.browserRuntimeEnvironmentId !== undefined &&
        page.browserRuntimeEnvironmentId !== environmentId) ||
      handle?.environmentId !== environmentId ||
      !handle.remotePageId ||
      handle.staged ||
      handle.restoredFromSession ||
      (page.remoteBrowserPageId && page.remoteBrowserPageId !== handle.remotePageId)
    ) {
      return
    }
    route = { kind: 'paired', environmentId, revision: pairingRevision }
  } else {
    if (handle || page.browserRuntimeEnvironmentId != null || page.remoteBrowserPageId) {
      return
    }
    if (owner.at !== 'local') {
      const ssh = resolveSshWorkspaceBrowserRouteEligibility(
        owner.at,
        state.settings,
        state.runtimeEnvironments
      )
      if (!ssh?.eligible) {
        return
      }
      route = { kind: 'ssh', targetId: ssh.targetId }
    }
  }

  openPageInSystemBrowser(url, tab, {
    route,
    isCurrent: () => {
      const live = useAppStore.getState()
      const current = getBrowserTabExternalPage(live, tab, wrapper.id)
      const liveOwner = resolveOwner(live, workspace)
      return (
        isSameExternalPage(current, source) &&
        liveOwner.kind === 'resolved' &&
        authorityKey(liveOwner.owner) === authorityKey(owner) &&
        (route?.kind !== 'ssh' ||
          resolveSshWorkspaceBrowserRouteEligibility(
            owner.at,
            live.settings,
            live.runtimeEnvironments
          )?.eligible === true)
      )
    }
  })
}
