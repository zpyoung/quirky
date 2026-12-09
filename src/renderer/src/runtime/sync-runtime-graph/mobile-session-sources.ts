import type { AppState } from '@/store/types'
import { EMPTY_NARROWED_BY_KEY } from './graph-state'
import { narrowedEntriesEqual } from './mobile-session-capture'
import type { MobileSessionPublicationInputs, MobileSessionWorktreeInputs } from './types'

export type MobileSessionSources = {
  state: AppState
  publication: MobileSessionPublicationInputs
  ambiguousTerminalTabIds: ReadonlySet<string>
}

// Keep this in step with buildMobileSessionWorktreeInputs; mounted terminals bypass this check.
export function mobileSessionSourcesUnchanged(
  id: string,
  before: MobileSessionSources,
  after: MobileSessionSources,
  inputs: MobileSessionWorktreeInputs
): boolean {
  const a = before.state
  const b = after.state
  const x = before.publication
  const y = after.publication
  if (
    a.worktreesByRepo !== b.worktreesByRepo ||
    a.tabsByWorktree[id] !== b.tabsByWorktree[id] ||
    a.unifiedTabsByWorktree[id] !== b.unifiedTabsByWorktree[id] ||
    a.groupsByWorktree[id] !== b.groupsByWorktree[id] ||
    a.tabBarOrderByWorktree[id] !== b.tabBarOrderByWorktree[id] ||
    a.activeGroupIdByWorktree[id] !== b.activeGroupIdByWorktree[id] ||
    a.layoutByWorktree?.[id] !== b.layoutByWorktree?.[id] ||
    x.browserTabsByWorktree[id] !== y.browserTabsByWorktree[id] ||
    a.activeBrowserTabIdByWorktree?.[id] !== b.activeBrowserTabIdByWorktree?.[id] ||
    x.openFileIndexes.byWorktreeAndId.get(id) !== y.openFileIndexes.byWorktreeAndId.get(id) ||
    x.generatedTitlesEnabled !== y.generatedTitlesEnabled ||
    x.terminalDockSyncEnabled !== y.terminalDockSyncEnabled ||
    x.terminalTheme !== y.terminalTheme
  ) {
    return false
  }
  if (
    inputs.openFileIds.length > 0 &&
    (x.editorDraftVersionByFileId !== y.editorDraftVersionByFileId ||
      (a.activeFileIdByWorktree?.[id] ?? a.activeFileId) !==
        (b.activeFileIdByWorktree?.[id] ?? b.activeFileId) ||
      (a.activeTabTypeByWorktree?.[id] ?? a.activeTabType) !==
        (b.activeTabTypeByWorktree?.[id] ?? b.activeTabType))
  ) {
    return false
  }
  if (
    inputs.browserWorkspaces.length > 0 &&
    (a.browserPagesByWorkspace !== b.browserPagesByWorkspace ||
      a.browserCertificateFailuresByPageId !== b.browserCertificateFailuresByPageId)
  ) {
    return false
  }
  for (const tab of b.tabsByWorktree[id] ?? []) {
    const key = tab.id
    if (
      before.ambiguousTerminalTabIds.has(key) !== after.ambiguousTerminalTabIds.has(key) ||
      (a.activeTabId === key) !== (b.activeTabId === key) ||
      a.terminalLayoutsByTabId[key] !== b.terminalLayoutsByTabId[key] ||
      a.runtimePaneTitlesByTabId?.[key] !== b.runtimePaneTitlesByTabId?.[key] ||
      a.nativeChatLaunchDraftByTabId?.[key] !== b.nativeChatLaunchDraftByTabId?.[key]
    ) {
      return false
    }
  }
  return narrowedEntriesEqual(
    inputs.agentStatusByPaneKey,
    y.agentStatusByWorktreeId.get(id) ?? EMPTY_NARROWED_BY_KEY
  )
}
