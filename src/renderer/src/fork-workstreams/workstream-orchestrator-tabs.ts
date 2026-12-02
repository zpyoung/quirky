import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import { isStructuredTab } from '../../../shared/structured-agent-session-tab'
import { parseWorkspaceKey } from '../../../shared/workspace-scope'
import type { AppState } from '@/store/types'

export type OrchestratorTabsState = Pick<
  AppState,
  | 'unifiedTabsByWorktree'
  | 'groupsByWorktree'
  | 'activeGroupIdByWorktree'
  | 'closeUnifiedTab'
  | 'activateTab'
  | 'focusGroup'
>

function homeWorktreeId(workstream: Workstream): string {
  const scope = parseWorkspaceKey(workstream.home.workspaceKey)
  return scope?.type === 'worktree' ? scope.worktreeId : workstream.home.workspaceKey
}

/**
 * Closes the home workspace's chat tabs bound to orchestrator sessions this workstream has since
 * replaced, so restarts leave one chat tab instead of a growing stack. Only sessions in
 * `priorSessionIds` are touched, so chat tabs the user opened in the home folder stay. A stale tab
 * stays until a tab for the current session exists; when the stale tab was the one showing, the
 * current session's tab takes its place first, and focus follows it into its own group when that
 * group differs. Group layout and focus are re-read per closed tab because closing one can remove
 * its group.
 */
export function sweepSupersededOrchestratorTabs(
  getState: () => OrchestratorTabsState,
  workstream: Workstream,
  priorSessionIds: ReadonlySet<string>
): void {
  const currentSessionId = workstream.orchestrator.agentSessionId
  if (!currentSessionId || priorSessionIds.size === 0) {
    return
  }
  const worktreeId = homeWorktreeId(workstream)
  const tabs = getState().unifiedTabsByWorktree[worktreeId] ?? []
  const chatTabs = tabs.filter(isStructuredTab)
  const currentTabs = chatTabs.filter((tab) => tab.entityId === currentSessionId)
  if (currentTabs.length === 0) {
    return
  }
  const stale = chatTabs.filter(
    (tab) => tab.entityId !== currentSessionId && priorSessionIds.has(tab.entityId)
  )
  for (const tab of stale) {
    const state = getState()
    const groups = state.groupsByWorktree[worktreeId] ?? []
    const focusedGroupId = state.activeGroupIdByWorktree[worktreeId]
    const wasShowing = groups.some(
      (group) => group.id === tab.groupId && group.activeTabId === tab.id
    )
    const wasFocused = wasShowing && focusedGroupId === tab.groupId
    const replacement =
      currentTabs.find((candidate) => candidate.groupId === tab.groupId) ??
      (wasFocused ? currentTabs[0] : undefined)
    if (wasShowing && replacement) {
      state.activateTab(replacement.id, { worktreeId, recordFocus: false })
      // activateTab focuses the replacement's group; a stale tab nobody was focused on must not steal it
      if (!wasFocused && focusedGroupId && groups.some((group) => group.id === focusedGroupId)) {
        state.focusGroup(worktreeId, focusedGroupId)
      }
    }
    state.closeUnifiedTab(tab.id, { preserveWorktreeSelection: true })
  }
}
