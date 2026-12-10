import { useAppStore } from '@/store'
import { createWebRuntimeSessionBrowserTab } from '@/runtime/web-runtime-browser-creation'
import { resolveBrowserSourceUnifiedTab } from '@/lib/browser-workspace-source-resolution'
import {
  captureRuntimeEnvironmentCall,
  captureWebSessionIntentOwner,
  matchesWebSessionIntentOwner
} from '@/runtime/web-runtime-session-environment'
import { unwrapRuntimeRpcResult } from '@/runtime/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '@/runtime/runtime-worktree-selector'
import { hasUnsentBrowserNotes } from '@/store/slices/browser/browser-page-annotation'
import { guardPinnedTabClose, resolvePinnedTabLabel } from '@/store/pinned-tab-close-guard'
import { moveWebRuntimeSessionTab } from '@/runtime/web-runtime-session-tab-move'
import { resolveHostSessionGroupIdForWebSessionTab } from '@/runtime/web-session-tabs-sync/tracking-mappings'
import { readBrowserClientHostId } from '@/runtime/browser-client-host-identity'
import { normalizeExternalBrowserUrl } from '../../../../shared/browser-url'
import { findBrowserWorkspaceForRemotePage } from '@/runtime/web-session-tabs-sync/mirrored-browser-tabs'
import { optionalRuntimeBrowserPlacementsEqual } from '@/runtime/web-session-tabs-sync/state-equality-tabs'

export type BrowserPageDeviceMoveTarget = {
  browserPageId: string
  worktreeId: string
  environmentId: string
  destination: 'client' | 'server'
}

export type BrowserPageDeviceMoveOutcome = 'moved' | 'kept-source' | 'failed' | 'pending'
const movingPages = new Set<string>()

export async function moveBrowserPageAcrossDevices({
  browserPageId,
  worktreeId,
  environmentId,
  destination
}: BrowserPageDeviceMoveTarget): Promise<BrowserPageDeviceMoveOutcome> {
  if (movingPages.has(browserPageId)) {
    return 'pending'
  }
  const state = useAppStore.getState()
  const source = resolveBrowserSourceUnifiedTab(state, browserPageId, worktreeId)
  const handle = state.remoteBrowserPageHandlesByPageId[browserPageId]
  if (!source || !handle || handle.environmentId !== environmentId || handle.staged) {
    return 'failed'
  }
  const readSource = (snapshot: typeof state) =>
    snapshot.browserPagesByWorkspace[source.entityId]?.find((page) => page.id === browserPageId)
  const sourcePage = readSource(state)
  const url = sourcePage && normalizeExternalBrowserUrl(sourcePage.url)
  if (!sourcePage || !url) {
    return 'failed'
  }
  const owner = captureWebSessionIntentOwner(environmentId)
  const isCurrent = () => matchesWebSessionIntentOwner(owner)
  const call = captureRuntimeEnvironmentCall(environmentId, owner.pairingRevision)
  const close = async (remotePageId: string): Promise<boolean> => {
    try {
      const result = unwrapRuntimeRpcResult(
        await call({
          method: 'browser.tabClose',
          params: { worktree: toRuntimeWorktreeSelector(worktreeId), page: remotePageId },
          timeoutMs: 15_000
        })
      )
      return Boolean(
        result && typeof result === 'object' && 'closed' in result && result.closed === true
      )
    } catch {
      return false
    }
  }
  movingPages.add(browserPageId)
  let changed =
    sourcePage.loading ||
    source.isPinned === true ||
    (handle.placement?.kind === 'client' &&
      handle.placement.browserHostClientId !== readBrowserClientHostId())
  const unwatch = useAppStore.subscribe((next, previous) => {
    if (!changed && next.browserPagesByWorkspace !== previous.browserPagesByWorkspace) {
      const page = readSource(next)
      changed = !page || page.url !== sourcePage.url || page.loading
    }
  })
  try {
    const hostGroupId = resolveHostSessionGroupIdForWebSessionTab({
      environmentId,
      worktreeId,
      tabId: source.id
    })
    let createdRemoteId = ''
    const created = await createWebRuntimeSessionBrowserTab({
      worktreeId,
      environmentId,
      url,
      profileId: handle.browserProfileId,
      placementPreference: destination,
      selectWorktree: false,
      clientTargetGroupId: source.groupId,
      clientAfterTabId: source.id,
      ...(hostGroupId ? { targetGroupId: hostGroupId } : {}),
      isCurrentRequest: isCurrent,
      onMaterialized: (id) => {
        createdRemoteId = id
      }
    })
    if (!created || !createdRemoteId || createdRemoteId === handle.remotePageId || !isCurrent()) {
      return 'failed'
    }
    const next = useAppStore.getState()
    const adopted = findBrowserWorkspaceForRemotePage(
      next,
      worktreeId,
      environmentId,
      createdRemoteId
    )
    const destinationHandle = adopted && next.remoteBrowserPageHandlesByPageId[adopted.page.id]
    if (!adopted || !destinationHandle || destinationHandle.staged) {
      return 'kept-source'
    }
    const nextPageId = adopted.page.id
    const ownDesktop =
      destinationHandle.placement?.kind === 'client' &&
      destinationHandle.placement.browserHostClientId === readBrowserClientHostId()
    if (destination === 'client' ? !ownDesktop : destinationHandle.placement?.kind === 'client') {
      await close(createdRemoteId)
      return 'failed'
    }
    if (destination === 'client') {
      next.setRemoteBrowserPageHandle(nextPageId, {
        ...destinationHandle,
        placedOnThisDevice: true
      })
    }
    const newTab = resolveBrowserSourceUnifiedTab(next, nextPageId, worktreeId)
    const order = next.groupsByWorktree[worktreeId]?.find(
      (group) => group.id === newTab?.groupId
    )?.tabOrder
    if (newTab && order?.includes(newTab.id) && isCurrent()) {
      await moveWebRuntimeSessionTab({
        kind: 'move-to-group',
        worktreeId,
        environmentId,
        tabId: newTab.id,
        targetGroupId: newTab.groupId,
        index: order.indexOf(newTab.id)
      })
      if (isCurrent()) {
        await moveWebRuntimeSessionTab({
          kind: 'reorder',
          worktreeId,
          environmentId,
          tabId: newTab.id,
          targetGroupId: newTab.groupId,
          tabOrder: order
        })
      }
    }
    const mayClose = () => {
      const live = useAppStore.getState()
      const liveTab = resolveBrowserSourceUnifiedTab(live, browserPageId, worktreeId)
      const liveHandle = live.remoteBrowserPageHandlesByPageId[browserPageId]
      const replacement = live.remoteBrowserPageHandlesByPageId[nextPageId]
      return (
        !changed &&
        isCurrent() &&
        liveTab?.id === source.id &&
        !liveTab.isPinned &&
        liveHandle?.environmentId === environmentId &&
        liveHandle.remotePageId === handle.remotePageId &&
        optionalRuntimeBrowserPlacementsEqual(liveHandle.placement, handle.placement) &&
        replacement?.environmentId === environmentId &&
        replacement.remotePageId === createdRemoteId &&
        !replacement.staged &&
        optionalRuntimeBrowserPlacementsEqual(replacement.placement, destinationHandle.placement) &&
        resolveBrowserSourceUnifiedTab(live, nextPageId, worktreeId) !== undefined
      )
    }
    if (!mayClose()) {
      return 'kept-source'
    }
    const { promise, resolve } = Promise.withResolvers<BrowserPageDeviceMoveOutcome>()
    guardPinnedTabClose({
      isPinned: false,
      tabLabel: resolvePinnedTabLabel(useAppStore.getState(), worktreeId, source.id),
      unsentNotes: hasUnsentBrowserNotes(useAppStore.getState(), source.entityId),
      onCancel: () => resolve('kept-source'),
      onClose: () => {
        if (!mayClose()) {
          resolve('kept-source')
          return
        }
        void close(handle.remotePageId).then((closed) => resolve(closed ? 'moved' : 'kept-source'))
      }
    })
    return await promise
  } finally {
    unwatch()
    movingPages.delete(browserPageId)
  }
}
