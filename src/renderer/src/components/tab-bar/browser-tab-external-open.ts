import { resolveOwner } from '@/lib/resolve-owner'
import { resolveSshWorkspaceBrowserRouteEligibility } from '@/lib/ssh-workspace-browser-route-eligibility'
import { getRuntimeEnvironmentRevision } from '@/runtime/runtime-environment-revision'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'
import type { BrowserPage, BrowserTab } from '../../../../shared/browser-workspace-types'
import { isLoopbackBrowserUrl } from '../../../../shared/loopback-browser-url'
import { sameRuntimeBrowserPlacement } from '../../../../shared/runtime-browser-placement'
import { getOpenableExternalUrl } from '../browser-pane/describe-page/browser-page-url-display'
import { getLiveBrowserUrl } from '../browser-pane/describe-page/live-browser-url-registry'
import { openPageInSystemBrowser } from '../browser-pane/describe-page/open-page-in-system-browser'

type TabIdentity = Pick<BrowserTab, 'id' | 'worktreeId'>
type ExternalPage = { page: BrowserPage; url: string; handle?: RemoteBrowserPageHandle }

export function getBrowserTabExternalPage(
  state: AppState,
  { id, worktreeId }: TabIdentity
): ExternalPage | null {
  const tab = state.browserTabsByWorktree[worktreeId]?.find((row) => row.id === id)
  if (!tab) {
    return null
  }
  const pages = state.browserPagesByWorkspace[id]
  const page = tab.activePageId ? pages?.find((row) => row.id === tab.activePageId) : pages?.[0]
  if (!page || page.workspaceId !== id || page.worktreeId !== worktreeId || page.docLocation) {
    return null
  }
  const handle = state.remoteBrowserPageHandlesByPageId[page.id]
  // The local guest registry is not authoritative for a server page that took over the same row.
  const rawUrl =
    (handle || page.browserRuntimeEnvironmentId != null) && handle?.placement?.kind !== 'client'
      ? page.url
      : (getLiveBrowserUrl(page.id) ?? page.url)
  const parsed = URL.parse(rawUrl)
  const url =
    parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      ? getOpenableExternalUrl(rawUrl)
      : null
  return url ? { page, url, handle } : null
}

export function openBrowserTabPageExternally(tab: TabIdentity): void {
  const state = useAppStore.getState()
  const source = getBrowserTabExternalPage(state, tab)
  if (!source) {
    return
  }
  const { page, url, handle } = source
  if (!isLoopbackBrowserUrl(url)) {
    openPageInSystemBrowser(url, tab)
    return
  }

  const workspace = { workspaceId: tab.worktreeId }
  const match = resolveOwner(state, workspace)
  if (match.kind !== 'resolved') {
    return
  }
  const { owner } = match
  if (owner.endpoint.kind === 'environment') {
    const { environmentId } = owner.endpoint
    const revision = getRuntimeEnvironmentRevision(environmentId)
    if (
      owner.at !== 'local' ||
      revision === undefined ||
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
    openPageInSystemBrowser(url, tab, {
      route: { kind: 'paired', environmentId, revision },
      isCurrent: () => {
        const currentState = useAppStore.getState()
        const current = getBrowserTabExternalPage(currentState, tab)
        const liveOwner = resolveOwner(currentState, workspace)
        const liveHandle = current?.handle
        return (
          current?.page.id === page.id &&
          current.page.browserRuntimeEnvironmentId === page.browserRuntimeEnvironmentId &&
          current.page.remoteBrowserPageId === page.remoteBrowserPageId &&
          current.url === url &&
          liveHandle?.environmentId === environmentId &&
          liveHandle.remotePageId === handle.remotePageId &&
          !liveHandle.staged &&
          !liveHandle.restoredFromSession &&
          (liveHandle.placement && handle.placement
            ? sameRuntimeBrowserPlacement(liveHandle.placement, handle.placement)
            : liveHandle.placement === handle.placement) &&
          liveOwner.kind === 'resolved' &&
          liveOwner.owner.endpoint.kind === 'environment' &&
          liveOwner.owner.endpoint.environmentId === environmentId &&
          liveOwner.owner.at === 'local' &&
          getRuntimeEnvironmentRevision(environmentId) === revision
        )
      }
    })
    return
  }

  if (handle || page.browserRuntimeEnvironmentId != null || page.remoteBrowserPageId) {
    return
  }
  const at = owner.at
  const sshRoute = resolveSshWorkspaceBrowserRouteEligibility(
    at,
    state.settings,
    state.runtimeEnvironments
  )
  if (at !== 'local' && !sshRoute?.eligible) {
    return
  }
  openPageInSystemBrowser(url, tab, {
    route: sshRoute ? { kind: 'ssh', targetId: sshRoute.targetId } : null,
    isCurrent: () => {
      const liveState = useAppStore.getState()
      const liveOwner = resolveOwner(liveState, workspace)
      const current = getBrowserTabExternalPage(liveState, tab)
      return (
        current?.page.id === page.id &&
        current.url === url &&
        !current.handle &&
        current.page.browserRuntimeEnvironmentId == null &&
        !current.page.remoteBrowserPageId &&
        liveOwner.kind === 'resolved' &&
        liveOwner.owner.endpoint.kind === 'self' &&
        liveOwner.owner.at === at &&
        (at === 'local' ||
          resolveSshWorkspaceBrowserRouteEligibility(
            at,
            liveState.settings,
            liveState.runtimeEnvironments
          )?.eligible === true)
      )
    }
  })
}
