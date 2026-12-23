// What a paired client keeps of its own in a workspace a server's layout frames draw. The server
// says which of its tabs exist and what they hold; where they sit, which one shows, and the tabs
// only this client has (a diff, a plugin panel, a page this machine hosts) are the client's.

import type { AppState } from '@/store/types'
import { deriveActiveSurfaceForWorktree } from '@/store/slices/tabs/tabs-surface'
import { pushRecentTabId } from '@/store/slices/tab-group-state'
import type { LayoutFrameSlices } from '@/store/workspace-layout-frame-slices'
import { shouldRetainStructuredAgentSessionLaunchTab } from '@/lib/structured-agent-session-launch-registry'
import type { Tab, TabGroup } from '../../../shared/tab-types'
import type { TerminalLayoutSnapshot, TerminalTab } from '../../../shared/terminal-tab-types'
import { toHostSessionTabId, toWebTerminalSurfaceTabId } from '../../../shared/terminal-surface-id'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host'
import {
  reconcileTerminalDockByPaneKey,
  TERMINAL_DOCK_ECHO_WINDOW_MS
} from './fork-terminal-dock/web-session-terminal-dock-reconcile'
import { resolveWebAgentSessionHandoff } from './web-agent-session-handoff'
import {
  isWebSessionBrowserPlacementGroupReserved,
  peekWebSessionBrowserPlacementGroup
} from './web-session-browser-placement'
import {
  reconcileClientOwnedTabPlacement,
  type ClientOwnedAdoptedTab
} from './web-session-client-owned-tab-placement'
import { peekWebSessionTerminalPlacementGroup } from './web-session-terminal-placement'
import {
  isAgentSessionTabOfAnotherHost,
  isMirroredTerminalOfAnotherEnvironment
} from './web-session-tabs-sync/mirror-row-ownership'
import { browserWorkspaceHasClientHostedEnvironmentPage } from './web-session-tabs-sync/mirrored-browser-tabs'

/** Tab ids each server's frames have named, so one a later frame leaves out reads as closed there. */
const publishedTabIds = new Map<string, Set<string>>()

function publishedBy(environmentId: string, key: string): Set<string> {
  const id = `${environmentId}\0${key}`
  const ids = publishedTabIds.get(id) ?? new Set<string>()
  publishedTabIds.set(id, ids)
  return ids
}

export function _resetServerPublishedTabsForTests(): void {
  publishedTabIds.clear()
}

type WorkspaceView = {
  state: AppState
  environmentId: string
  key: string
  built: LayoutFrameSlices
  published: ReadonlySet<string>
}

/** The client's own tab showing the same page as one of the server's, by the server's page id. */
function clientPageTabs(view: WorkspaceView): Map<string, Tab> {
  const { state, environmentId, key } = view
  const tabs = new Map<string, Tab>()
  for (const tab of state.unifiedTabsByWorktree[key] ?? []) {
    if (tab.contentType !== 'browser') {
      continue
    }
    for (const page of state.browserPagesByWorkspace[tab.entityId] ?? []) {
      const handle = state.remoteBrowserPageHandlesByPageId[page.id]
      if (handle?.environmentId === environmentId) {
        tabs.set(handle.remotePageId, tab)
      }
    }
  }
  return tabs
}

function isClientBrowserTab({ state, environmentId, key, published }: WorkspaceView, tab: Tab) {
  const workspace = (state.browserTabsByWorktree[key] ?? []).find(({ id }) => id === tab.entityId)
  if (!workspace) {
    return false
  }
  const handles = (state.browserPagesByWorkspace[workspace.id] ?? []).flatMap(
    (page) => state.remoteBrowserPageHandlesByPageId[page.id] ?? []
  )
  // A page this machine hosts, or one the server has not taken yet, outlives a frame without it.
  return (
    !handles.some((handle) => handle.environmentId === environmentId) ||
    handles.some((handle) => handle.staged === true || handle.restoredFromSession === true) ||
    (!published.has(tab.id) &&
      browserWorkspaceHasClientHostedEnvironmentPage(state, workspace, environmentId))
  )
}

function isClientTerminalTab({ state, environmentId, key, built }: WorkspaceView, tab: Tab) {
  const row = (state.tabsByWorktree[key] ?? []).find(({ id }) => id === tab.entityId)
  if (!row) {
    return false
  }
  if (isMirroredTerminalOfAnotherEnvironment(state, row, environmentId)) {
    return true
  }
  const hostTabId = resolveWebAgentSessionHandoff({
    environmentId,
    worktreeId: key,
    provisionalTabId: tab.id
  })
  return (
    hostTabId !== null &&
    !(built.tabsByWorktree[key] ?? []).some(({ id }) => id === toWebTerminalSurfaceTabId(hostTabId))
  )
}

/** Whether a tab the server's frame leaves out is this client's to keep. */
function isClientTab(view: WorkspaceView, tab: Tab): boolean {
  const { state, environmentId, key, published } = view
  switch (tab.contentType) {
    case 'terminal':
      return isClientTerminalTab(view, tab)
    case 'browser':
      return isClientBrowserTab(view, tab)
    case 'agent-session':
      return (
        isAgentSessionTabOfAnotherHost(state, tab, toRuntimeExecutionHostId(environmentId)) ||
        shouldRetainStructuredAgentSessionLaunchTab(key, tab.entityId)
      )
    case 'editor':
      return (
        !published.has(tab.id) &&
        !state.openFiles.some(
          (file) =>
            file.id === tab.entityId &&
            file.worktreeId === key &&
            file.runtimeEnvironmentId === environmentId &&
            file.mirroredFromRuntimeSession === true
        )
      )
    default:
      return !published.has(tab.id)
  }
}

/** Groups the client asked for when it created a tab the server is only now publishing. */
function requestedPlacements(view: WorkspaceView, tabs: readonly Tab[]): ClientOwnedAdoptedTab[] {
  const { state, environmentId, key: worktreeId, built } = view
  return tabs.flatMap((tab) => {
    if (tab.contentType === 'terminal') {
      const hostTabId = toHostSessionTabId(tab.id)
      const groupId = peekWebSessionTerminalPlacementGroup({ environmentId, worktreeId, hostTabId })
      return groupId ? [{ tabId: tab.id, groupId }] : []
    }
    const pageIds = [
      ...((built.browserTabsByWorktree[worktreeId] ?? []).find(({ id }) => id === tab.entityId)
        ?.pageIds ?? []),
      ...(state.browserPagesByWorkspace[tab.entityId] ?? []).flatMap(
        (page) => state.remoteBrowserPageHandlesByPageId[page.id]?.remotePageId ?? []
      )
    ]
    const groupId = pageIds
      .map((remotePageId) =>
        peekWebSessionBrowserPlacementGroup({ environmentId, worktreeId, remotePageId })
      )
      .find((id) => id !== undefined)
    return groupId ? [{ tabId: tab.id, groupId }] : []
  })
}

/**
 * Server file id → the id of this client's unowned record of that file, from before the server took
 * its workspace (a converted SSH host). The unsaved draft is keyed by that id.
 */
function ownFileIds({ state, key, built }: WorkspaceView): Map<string, string> {
  const tabs = new Map((state.unifiedTabsByWorktree[key] ?? []).map((tab) => [tab.id, tab]))
  const ids = new Map<string, string>()
  for (const tab of built.unifiedTabsByWorktree[key] ?? []) {
    const existing = tabs.get(tab.id)
    if (tab.contentType !== 'editor' || existing?.contentType !== 'editor') {
      continue
    }
    const served = built.openFiles.find((file) => file.id === tab.entityId)
    const own = state.openFiles.find(
      (file) =>
        file.id === existing.entityId &&
        file.worktreeId === key &&
        file.mode === 'edit' &&
        !file.runtimeEnvironmentId
    )
    if (served && own?.filePath === served.filePath) {
      ids.set(served.id, own.id)
    }
  }
  return ids
}

// Why: closing a tab returns to the last visited one, so a shown tab must count as visited.
function withShownTabsVisited(groups: readonly TabGroup[]): TabGroup[] {
  return groups.map((group) =>
    !group.activeTabId || group.recentTabIds?.at(-1) === group.activeTabId
      ? group
      : { ...group, recentTabIds: pushRecentTabId(group.recentTabIds, group.activeTabId) }
  )
}

/**
 * The frames' page records, named as that server's so its session.tabs rows are not read as echoes.
 * A page this client already shows keeps only the client's record.
 */
function serverPages(
  { environmentId, key, built }: WorkspaceView,
  replacedBrowserIds: ReadonlySet<string>
): LayoutFrameSlices['browserPagesByWorkspace'] {
  const pages = { ...built.browserPagesByWorkspace }
  for (const { id } of built.browserTabsByWorktree[key] ?? []) {
    if (replacedBrowserIds.has(id)) {
      delete pages[id]
    } else if (pages[id]) {
      pages[id] = pages[id].map((page) => ({
        ...page,
        browserRuntimeEnvironmentId: environmentId,
        remoteBrowserPageId: page.remoteBrowserPageId ?? page.id
      }))
    }
  }
  return pages
}

function withKey<T>(map: Record<string, T>, key: string, value: T): Record<string, T> {
  return { ...map, [key]: value }
}

function withClientDock(state: AppState, tab: Tab, existing: Tab | undefined, now: number): Tab {
  const dock = reconcileTerminalDockByPaneKey(
    tab.terminalDockByPaneKey,
    existing?.terminalDockByPaneKey,
    (paneKey) => {
      const changedAt = state.terminalDockPendingMutationsByPaneKey?.[paneKey]
      return changedAt !== undefined && now - changedAt < TERMINAL_DOCK_ECHO_WINDOW_MS
    }
  )
  return dock ? { ...tab, terminalDockByPaneKey: dock } : tab
}

/** A server's terminal was not restored here: its row names the pane's terminal and owes no spawn. */
function serverTerminalRow(
  row: TerminalTab,
  layout: TerminalLayoutSnapshot | undefined
): TerminalTab {
  const { pendingActivationSpawn: _spawn, restoredFromSession: _restored, ...rest } = row
  const leafId = layout?.activeLeafId
  return { ...rest, ptyId: (leafId && layout?.ptyIdsByLeafId?.[leafId]) || null }
}

function workspaceWithClientView(view: WorkspaceView, now: number): LayoutFrameSlices {
  const { state, key } = view
  const existing = state.unifiedTabsByWorktree[key] ?? []
  const existingById = new Map(existing.map((tab) => [tab.id, tab]))
  const pageTabs = clientPageTabs(view)
  const builtBrowsers = view.built.browserTabsByWorktree[key] ?? []
  const renamed = new Map<string, string>()
  const ownFiles = ownFileIds(view)
  const openFiles = view.built.openFiles.filter(
    (file) => file.worktreeId !== key || !ownFiles.has(file.id)
  )
  const replacedBrowserIds = new Set<string>()
  const serverRows = (view.built.tabsByWorktree[key] ?? []).map((row) =>
    serverTerminalRow(row, view.built.terminalLayoutsByTabId[row.id])
  )

  const serverTabs = (view.built.unifiedTabsByWorktree[key] ?? []).map((tab): Tab => {
    if (tab.contentType === 'browser') {
      const pageIds = builtBrowsers.find(({ id }) => id === tab.entityId)?.pageIds ?? []
      const own = pageIds.map((pageId) => pageTabs.get(pageId)).find((entry) => entry !== undefined)
      if (own && own.entityId !== tab.entityId) {
        // This client already shows the page, maybe as its host: its tab stays, under the server's props.
        replacedBrowserIds.add(tab.entityId)
        return { ...tab, id: own.id, entityId: own.entityId, label: own.label }
      }
    }
    const ownFileId = tab.contentType === 'editor' ? ownFiles.get(tab.entityId) : undefined
    if (ownFileId !== undefined) {
      return { ...tab, entityId: ownFileId }
    }
    if (tab.contentType === 'editor' && !existingById.has(tab.id)) {
      const own = existing.find(
        (entry) => entry.contentType === 'editor' && entry.entityId === tab.entityId
      )
      if (own) {
        renamed.set(own.id, tab.id)
      }
    }
    return tab.contentType === 'terminal'
      ? withClientDock(state, tab, existingById.get(tab.id), now)
      : tab
  })
  const serverIds = new Set(serverTabs.map((tab) => tab.id))
  const clientTabs = existing.filter(
    (tab) => !serverIds.has(tab.id) && !renamed.has(tab.id) && isClientTab(view, tab)
  )
  const groups = state.groupsByWorktree[key] ?? []
  // The first frames of a workspace this client has no groups for are shown as the server has them.
  if (groups.length === 0) {
    return {
      ...view.built,
      openFiles,
      browserPagesByWorkspace: serverPages(view, replacedBrowserIds),
      tabsByWorktree: withKey(view.built.tabsByWorktree, key, serverRows),
      unifiedTabsByWorktree: withKey(view.built.unifiedTabsByWorktree, key, serverTabs),
      groupsByWorktree: withKey(
        view.built.groupsByWorktree,
        key,
        withShownTabsVisited(view.built.groupsByWorktree[key] ?? [])
      )
    }
  }

  const placedIds = new Set(
    groups.flatMap((group) => group.tabOrder.map((id) => renamed.get(id) ?? id))
  )
  const tabs = [...serverTabs, ...clientTabs]
  const placement = reconcileClientOwnedTabPlacement({
    currentGroups: groups,
    worktreeId: key,
    validUnifiedTabIds: new Set(tabs.map((tab) => tab.id)),
    adoptedTabs: serverTabs
      .filter((tab) => !placedIds.has(tab.id))
      .map((tab) => ({ tabId: tab.id, groupId: tab.groupId })),
    placementMoves: requestedPlacements(view, serverTabs),
    rekeyedTabIds: renamed,
    intentTabId: null,
    reservedEmptyGroupFallbackTabId: null,
    currentActiveGroupId: state.activeGroupIdByWorktree[key] ?? null,
    currentLayout: state.layoutByWorktree[key] ?? null,
    isGroupReserved: (groupId) =>
      isWebSessionBrowserPlacementGroupReserved({ worktreeId: key, groupId })
  })
  const nextGroups = placement.groups ?? []
  const groupIdByTabId = new Map(
    nextGroups.flatMap((group) => group.tabOrder.map((id) => [id, group.id] as const))
  )

  const clientEntities = (kind: Tab['contentType']): Set<string> =>
    new Set(clientTabs.filter((tab) => tab.contentType === kind).map((tab) => tab.entityId))
  const clientTerminals = clientEntities('terminal')
  const keptBrowsers = new Set([
    ...clientEntities('browser'),
    ...serverTabs.filter((tab) => tab.contentType === 'browser').map((tab) => tab.entityId)
  ])
  const shownBrowsers = builtBrowsers.filter(({ id }) => !replacedBrowserIds.has(id))
  const shownBrowserIds = new Set(shownBrowsers.map(({ id }) => id))
  const terminalRows = (state.tabsByWorktree[key] ?? []).filter((row) =>
    clientTerminals.has(row.id)
  )
  const terminalLayouts = { ...view.built.terminalLayoutsByTabId }
  for (const { id } of terminalRows) {
    const layout = state.terminalLayoutsByTabId[id]
    if (layout) {
      terminalLayouts[id] = layout
    }
  }
  const next: LayoutFrameSlices = {
    ...view.built,
    openFiles,
    browserPagesByWorkspace: serverPages(view, replacedBrowserIds),
    unifiedTabsByWorktree: withKey(
      view.built.unifiedTabsByWorktree,
      key,
      tabs.map((tab) => {
        const groupId = groupIdByTabId.get(tab.id) ?? tab.groupId
        return groupId === tab.groupId ? tab : { ...tab, groupId }
      })
    ),
    tabsByWorktree: withKey(view.built.tabsByWorktree, key, [...serverRows, ...terminalRows]),
    terminalLayoutsByTabId: terminalLayouts,
    browserTabsByWorktree: withKey(view.built.browserTabsByWorktree, key, [
      ...shownBrowsers,
      ...(state.browserTabsByWorktree[key] ?? []).filter(
        // session.tabs can list a page before the frame that shows its tab.
        ({ id }) => !shownBrowserIds.has(id) && (keptBrowsers.has(id) || !view.published.has(id))
      )
    ]),
    groupsByWorktree: withKey(view.built.groupsByWorktree, key, withShownTabsVisited(nextGroups))
  }
  if (placement.layout) {
    next.layoutByWorktree = withKey(next.layoutByWorktree, key, placement.layout)
  }
  if (placement.activeGroupId) {
    next.activeGroupIdByWorktree = withKey(
      next.activeGroupIdByWorktree,
      key,
      placement.activeGroupId
    )
  }
  return withShownTab(state, next, key)
}

/** The per-kind selections follow the tab that shows; a frame's own view cannot name a client's tab. */
function withShownTab(state: AppState, built: LayoutFrameSlices, key: string): LayoutFrameSlices {
  const shown = deriveActiveSurfaceForWorktree(
    { ...state, ...built, openFiles: [...state.openFiles, ...built.openFiles] },
    key
  )
  return {
    ...built,
    activeTabTypeByWorktree: withKey(built.activeTabTypeByWorktree, key, shown.activeTabType),
    activeFileIdByWorktree: withKey(built.activeFileIdByWorktree, key, shown.activeFileId),
    activeBrowserTabIdByWorktree: withKey(
      built.activeBrowserTabIdByWorktree,
      key,
      shown.activeBrowserTabId
    ),
    activeTabIdByWorktree: withKey(built.activeTabIdByWorktree, key, shown.activeTabId)
  }
}

/** `built` for `keys` as this paired client shows it: the server's records in the client's view. */
export function withClientView(
  environmentId: string,
  state: AppState,
  built: LayoutFrameSlices,
  keys: readonly string[],
  now = Date.now()
): LayoutFrameSlices {
  const keySet = new Set(keys)
  // Closing one of these goes to the server, and a restart does not take it for the client's own.
  let next: LayoutFrameSlices = {
    ...built,
    openFiles: built.openFiles.map((file) =>
      keySet.has(file.worktreeId) && file.runtimeEnvironmentId === environmentId
        ? { ...file, mirroredFromRuntimeSession: true }
        : file
    )
  }
  for (const key of keys) {
    const published = publishedBy(environmentId, key)
    const named = (next.unifiedTabsByWorktree[key] ?? []).flatMap((tab) => [tab.id, tab.entityId])
    next = workspaceWithClientView({ state, environmentId, key, built: next, published }, now)
    for (const id of named) {
      published.add(id)
    }
  }
  return next
}
