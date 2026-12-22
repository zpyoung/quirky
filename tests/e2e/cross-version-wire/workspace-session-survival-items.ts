import type { WorkspaceSessionState } from '../../../src/shared/workspace-session-state-types'

export type SessionPartitions = Record<string, WorkspaceSessionState>

/**
 * Everything a user would miss from a stored layout, one named entry each, so a failed comparison
 * says which item was lost or changed.
 */
export function sessionSurvivalItems(partitions: SessionPartitions): Record<string, unknown> {
  const items: Record<string, unknown> = {}
  const connections = new Set<string>()
  for (const [host, session] of Object.entries(partitions)) {
    const workspaces = new Set(
      [
        session.tabsByWorktree,
        session.unifiedTabs,
        session.openFilesByWorktree,
        session.browserTabsByWorktree
      ].flatMap((record) => Object.keys(record ?? {}))
    )
    for (const workspace of workspaces) {
      addWorkspaceItems(items, `${host} ${workspace}`, session, workspace)
    }
    addPartitionItems(items, host, session)
    for (const targetId of session.activeConnectionIdsAtShutdown ?? []) {
      connections.add(targetId)
    }
  }
  items['SSH targets to reconnect'] = [...connections].sort()
  return items
}

function addWorkspaceItems(
  items: Record<string, unknown>,
  at: string,
  session: WorkspaceSessionState,
  workspace: string
): void {
  for (const group of session.tabGroups?.[workspace] ?? []) {
    items[`${at}: tab order of group ${group.id}`] = group.tabOrder
    items[`${at}: active tab of group ${group.id}`] = group.activeTabId
  }
  items[`${at}: group layout`] = session.tabGroupLayouts?.[workspace]
  items[`${at}: active group`] = session.activeGroupIdByWorktree?.[workspace]
  items[`${at}: active file`] = session.activeFileIdByWorktree?.[workspace]
  for (const tab of session.unifiedTabs?.[workspace] ?? []) {
    items[`${at}: tab ${tab.id}`] = {
      entityId: tab.entityId,
      contentType: tab.contentType,
      groupId: tab.groupId,
      customLabel: tab.customLabel,
      isPinned: tab.isPinned ?? false,
      isPreview: tab.isPreview ?? false,
      agentSessionAgent: tab.agentSessionAgent,
      terminalDock: tab.terminalDockByPaneKey
    }
  }
  const rows = [...(session.tabsByWorktree[workspace] ?? [])].sort(
    (a, b) => a.sortOrder - b.sortOrder
  )
  items[`${at}: terminal order`] = rows.map((row) => row.id)
  for (const row of rows) {
    const layout = session.terminalLayoutsByTabId[row.id]
    items[`${at}: custom title of terminal ${row.id}`] = row.customTitle
    items[`${at}: panes and ratios of terminal ${row.id}`] = layout?.root
    items[`${at}: focused pane of terminal ${row.id}`] = layout?.activeLeafId
    items[`${at}: bindings of terminal ${row.id}`] = layout?.ptyIdsByLeafId
  }
  for (const file of session.openFilesByWorktree?.[workspace] ?? []) {
    items[`${at}: editor file ${file.filePath}`] = {
      relativePath: file.relativePath,
      language: file.language,
      isPreview: file.isPreview ?? false,
      isUntitled: file.isUntitled ?? false,
      draft: file.dirtyDraftContent
    }
  }
  for (const tab of session.browserTabsByWorktree?.[workspace] ?? []) {
    items[`${at}: browser tab ${tab.id}`] = {
      url: tab.url,
      title: tab.title,
      pageIds: tab.pageIds,
      pages: session.browserPagesByWorkspace?.[tab.id]?.map((page) => [page.id, page.url])
    }
  }
}

function addPartitionItems(
  items: Record<string, unknown>,
  host: string,
  session: WorkspaceSessionState
): void {
  for (const [tabId, record] of Object.entries(session.closedTerminalTabTombstonesByTabId ?? {})) {
    items[`${host}: closed tab record ${tabId}`] = record
  }
  for (const [paneKey, record] of Object.entries(session.sleepingAgentSessionsByPaneKey ?? {})) {
    items[`${host}: sleeping agent ${paneKey}`] = record
  }
  for (const [paneKey, id] of Object.entries(session.terminalPtyIncarnationsByPaneKey ?? {})) {
    items[`${host}: incarnation of pane ${paneKey}`] = id
  }
  items[`${host}: workspaces to reconnect`] = [
    ...(session.activeWorktreeIdsOnShutdown ?? [])
  ].sort()
  items[`${host}: relay sessions to reattach`] = session.remoteSessionIdsByTabId ?? {}
}
