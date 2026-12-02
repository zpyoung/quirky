import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import { isStructuredTab } from '../../../shared/structured-agent-session-tab'
import { parseWorkspaceKey } from '../../../shared/workspace-scope'
import type { AppState } from '@/store/types'

export type OrchestratorTabsState = Pick<
  AppState,
  'unifiedTabsByWorktree' | 'groupsByWorktree' | 'closeUnifiedTab' | 'activateTab'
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
 * current session's tab takes its place first.
 */
export function sweepSupersededOrchestratorTabs(
  state: OrchestratorTabsState,
  workstream: Workstream,
  priorSessionIds: ReadonlySet<string>
): void {
  const currentSessionId = workstream.orchestrator.agentSessionId
  if (!currentSessionId || priorSessionIds.size === 0) {
    return
  }
  const worktreeId = homeWorktreeId(workstream)
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const chatTabs = tabs.filter(isStructuredTab)
  const currentTabs = chatTabs.filter((tab) => tab.entityId === currentSessionId)
  if (currentTabs.length === 0) {
    return
  }
  const stale = chatTabs.filter(
    (tab) => tab.entityId !== currentSessionId && priorSessionIds.has(tab.entityId)
  )
  const groups = state.groupsByWorktree[worktreeId] ?? []
  for (const tab of stale) {
    const wasShowing = groups.some(
      (group) => group.id === tab.groupId && group.activeTabId === tab.id
    )
    const replacement = currentTabs.find((candidate) => candidate.groupId === tab.groupId)
    if (wasShowing && replacement) {
      state.activateTab(replacement.id, { worktreeId, recordFocus: false })
    }
    state.closeUnifiedTab(tab.id, { preserveWorktreeSelection: true })
  }
}
