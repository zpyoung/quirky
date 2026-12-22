import type { RuntimeMobileSessionTabsResult } from '../../../../shared/runtime-types'
import { toWebTerminalSurfaceTabId } from '../../../../shared/terminal-surface-id'
import { expectMovedTabSelection } from '../layout-owner-pane-intents'
import { tabSelectionKey, tabSelectionPatch } from '../../store/slices/tabs/moved-tab-selection'
import { layoutContainsLeafId } from '../../../../shared/workspace-layout/terminal-pane-tree'
import { applyBrowserRecordUpdates, type BrowserRecordInput } from './apply-browser-records'
import { retractedBrowserTabPatch } from './frame-drawn-retracted-browser-tabs'
import { buildMirroredRuntimePaneTitlePatch } from './runtime-pane-title-patch'
import { sameBrowserTabs } from './state-equality-tabs'
import { buildMirroredAgentStatusPatch } from './agent-status-patch'
import {
  buildRemirroredClosedTabMarkerLiftPatch,
  buildRetractedMirroredTabSweepPatch
} from './agent-status-primitives'
import { collectCollidingRetractionPaneKeys } from './retraction-pane-ownership'
import { isWebSessionTabsWorktreeRemovalFrame } from './session-tabs-inventory-absence'
import type {
  MirroredTerminalTab,
  WebSessionTabsBatchContext,
  WebSessionTabsSyncState
} from './state'
import {
  sameStringArray,
  withWorktreeEntry,
  writableWebSessionTabsRecord
} from './state-equality-core'
import { buildMirroredTerminalTabs } from './terminal-build'
import { isMirroredTerminalSurfaceId, isTerminalSurfaceTab } from './terminal-surfaces'

type FrameDrawnSnapshotStages = BrowserRecordInput & {
  honorSnapshotActiveFocus: boolean
  intentUnifiedTabId: string | null
  callerFocusIntentTab: RuntimeMobileSessionTabsResult['tabs'][number] | null
}

/** The tab this client asked for: shown now, or in the frame that first draws it. */
function requestedFocusPatch(
  state: WebSessionTabsSyncState,
  worktreeId: string,
  { honorSnapshotActiveFocus, intentUnifiedTabId, callerFocusIntentTab }: FrameDrawnSnapshotStages
): Partial<WebSessionTabsSyncState> {
  if (!honorSnapshotActiveFocus || !intentUnifiedTabId) {
    return {}
  }
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find(({ id }) => id === intentUnifiedTabId)
  if (!tab) {
    expectMovedTabSelection({
      worktreeId,
      tabId: intentUnifiedTabId,
      fromGroupId: '',
      selection: tabSelectionKey(state, worktreeId)
    })
    return {}
  }
  const layout = state.terminalLayoutsByTabId[tab.entityId]
  const leafId = callerFocusIntentTab?.type === 'terminal' ? callerFocusIntentTab.leafId : null
  return {
    ...tabSelectionPatch(state, tab),
    ...(layout && leafId && layoutContainsLeafId(layout.root, leafId)
      ? {
          terminalLayoutsByTabId: {
            ...state.terminalLayoutsByTabId,
            [tab.entityId]: { ...layout, activeLeafId: leafId }
          }
        }
      : {})
  }
}

/** What pages show, which frames do not carry. */
function browserContentPatch(stages: FrameDrawnSnapshotStages): Partial<WebSessionTabsSyncState> {
  const { state, worktreeId, nextBrowserTabs } = stages
  const next = applyBrowserRecordUpdates(stages)
  const browserTabsByWorktree = withWorktreeEntry(
    state,
    'browserTabsByWorktree',
    worktreeId,
    nextBrowserTabs,
    sameBrowserTabs,
    undefined
  )
  return {
    ...(browserTabsByWorktree !== state.browserTabsByWorktree ? { browserTabsByWorktree } : {}),
    ...(next.nextBrowserPagesByWorkspace !== state.browserPagesByWorkspace
      ? { browserPagesByWorkspace: next.nextBrowserPagesByWorkspace }
      : {}),
    ...(next.nextRemoteBrowserPageHandlesByPageId !== state.remoteBrowserPageHandlesByPageId
      ? { remoteBrowserPageHandlesByPageId: next.nextRemoteBrowserPageHandlesByPageId }
      : {}),
    ...(next.nextBrowserCertificateFailuresByPageId !== state.browserCertificateFailuresByPageId
      ? { browserCertificateFailuresByPageId: next.nextBrowserCertificateFailuresByPageId }
      : {}),
    ...(next.nextBrowserAudiblePageIds !== state.browserAudiblePageIds
      ? { browserAudiblePageIds: next.nextBrowserAudiblePageIds }
      : {}),
    ...(next.nextBrowserAudioMutedTabIds !== state.browserAudioMutedTabIds
      ? { browserAudioMutedTabIds: next.nextBrowserAudioMutedTabIds }
      : {})
  }
}

/** Which terminals are live per tab, which only session.tabs knows; a retracted tab's records go. */
function terminalHandlePatch(
  state: WebSessionTabsSyncState,
  mirroredTerminalTabs: readonly MirroredTerminalTab[],
  retractedTabIds: readonly string[],
  hostRetiredTabIds: readonly string[],
  batchContext?: WebSessionTabsBatchContext
): Partial<WebSessionTabsSyncState> {
  let ptyIdsByTabId = state.ptyIdsByTabId
  const writablePtyIds = () =>
    ptyIdsByTabId === state.ptyIdsByTabId
      ? writableWebSessionTabsRecord(state, 'ptyIdsByTabId', batchContext)
      : ptyIdsByTabId
  for (const tabId of retractedTabIds) {
    if (ptyIdsByTabId[tabId]) {
      ptyIdsByTabId = writablePtyIds()
      delete ptyIdsByTabId[tabId]
    }
  }
  for (const { tab, ptyIds } of mirroredTerminalTabs) {
    const current = ptyIdsByTabId[tab.id]
    if (ptyIds.length === 0 ? !current : sameStringArray(current ?? [], ptyIds)) {
      continue
    }
    ptyIdsByTabId = writablePtyIds()
    if (ptyIds.length === 0) {
      delete ptyIdsByTabId[tab.id]
    } else {
      ptyIdsByTabId[tab.id] = ptyIds
    }
  }
  let localOnly = state.localOnlyScrollbackByTabId
  for (const tabId of hostRetiredTabIds) {
    if (localOnly?.[tabId]) {
      localOnly =
        localOnly === state.localOnlyScrollbackByTabId
          ? writableWebSessionTabsRecord(state, 'localOnlyScrollbackByTabId', batchContext)
          : localOnly
      delete localOnly[tabId]
    }
  }
  return {
    ...(ptyIdsByTabId !== state.ptyIdsByTabId ? { ptyIdsByTabId } : {}),
    ...(localOnly !== state.localOnlyScrollbackByTabId
      ? { localOnlyScrollbackByTabId: localOnly }
      : {})
  }
}

/**
 * A frame-drawn workspace's share of one snapshot: live terminal handles, agent status, titles,
 * unread markers, what its pages show and the focus this client asked for. Its tabs, layout and
 * pane bindings belong to the layout frames, except a browser tab whose page the server retracts.
 */
export function buildFrameDrawnWorkspaceStatusPatch(
  state: WebSessionTabsSyncState,
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  worktreeId: string,
  previousSnapshotTabIds: ReadonlySet<string>,
  now: number,
  stages: FrameDrawnSnapshotStages,
  batchContext?: WebSessionTabsBatchContext
): WebSessionTabsSyncState | Partial<WebSessionTabsSyncState> {
  const currentTerminalTabs = state.tabsByWorktree[worktreeId] ?? []
  const terminalSurfaceTabs = snapshot.tabs.filter(isTerminalSurfaceTab)
  const publishedTabIds = new Set(
    terminalSurfaceTabs.map((surface) => toWebTerminalSurfaceTabId(surface.parentTabId))
  )
  const removalFrame = isWebSessionTabsWorktreeRemovalFrame(snapshot)
  // Why both sources: frames may drop a retracted tab before or after the host's snapshot says so.
  const retractedTabIds = [
    ...new Set([
      ...previousSnapshotTabIds,
      ...currentTerminalTabs.map((tab) => tab.id).filter(isMirroredTerminalSurfaceId)
    ])
  ].filter((tabId) => !publishedTabIds.has(tabId))

  const retractionPaneKeys = collectCollidingRetractionPaneKeys(
    state,
    retractedTabIds,
    environmentId,
    worktreeId,
    batchContext
  )
  // Only consulted for titles and for pane bindings retained through a pruned leaf; never written.
  const mirroredTerminalTabs = buildMirroredTerminalTabs(
    snapshot,
    environmentId,
    new Map(currentTerminalTabs.map((tab) => [tab.id, tab])),
    state.terminalLayoutsByTabId,
    state.ptyIdsByTabId,
    0,
    now
  )
  const agentStatusPatch = buildMirroredAgentStatusPatch(
    state,
    currentTerminalTabs,
    terminalSurfaceTabs,
    mirroredTerminalTabs,
    environmentId,
    worktreeId,
    new Set(removalFrame ? [] : retractedTabIds),
    now,
    batchContext
  )
  const retiredTabs = new Set(retractedTabIds)
  // The sweep requires the retired tabs to be absent; frames may still hold them, so hide them here only.
  const sweepTabsByWorktree = {
    ...state.tabsByWorktree,
    [worktreeId]: currentTerminalTabs.filter((tab) => !retiredTabs.has(tab.id))
  }
  const retractedTabSweepPatch = removalFrame
    ? null
    : buildRetractedMirroredTabSweepPatch(
        state,
        sweepTabsByWorktree,
        agentStatusPatch,
        retractedTabIds,
        retractionPaneKeys,
        batchContext
      )
  const remirroredClosedTabLiftPatch = buildRemirroredClosedTabMarkerLiftPatch(
    retractedTabSweepPatch?.recentlyClosedAgentStatusTabIds ??
      state.recentlyClosedAgentStatusTabIds,
    publishedTabIds
  )

  let nextUnreadTerminalTabs = state.unreadTerminalTabs
  for (const tabId of retractedTabIds) {
    if (!nextUnreadTerminalTabs[tabId]) {
      continue
    }
    if (nextUnreadTerminalTabs === state.unreadTerminalTabs) {
      nextUnreadTerminalTabs = writableWebSessionTabsRecord(
        state,
        'unreadTerminalTabs',
        batchContext
      )
    }
    delete nextUnreadTerminalTabs[tabId]
  }

  const content = browserContentPatch(stages)
  const retracted = retractedBrowserTabPatch({ ...state, ...content }, stages)
  const patch: Partial<WebSessionTabsSyncState> = {
    ...terminalHandlePatch(
      state,
      mirroredTerminalTabs,
      retractedTabIds,
      // Why not every retracted id: a tab a frame drew before this snapshot lists it keeps its scrollback.
      [...previousSnapshotTabIds].filter((tabId) => !publishedTabIds.has(tabId)),
      batchContext
    ),
    ...content,
    ...retracted,
    ...requestedFocusPatch({ ...state, ...content, ...retracted }, worktreeId, stages),
    ...buildMirroredRuntimePaneTitlePatch(
      state,
      mirroredTerminalTabs,
      terminalSurfaceTabs,
      now,
      batchContext
    ),
    ...agentStatusPatch,
    ...retractedTabSweepPatch,
    ...remirroredClosedTabLiftPatch,
    ...(nextUnreadTerminalTabs !== state.unreadTerminalTabs
      ? { unreadTerminalTabs: nextUnreadTerminalTabs }
      : {})
  }
  return Object.keys(patch).length === 0 ? state : patch
}
