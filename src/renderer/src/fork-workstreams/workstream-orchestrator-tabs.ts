import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import { isStructuredTab } from '../../../shared/structured-agent-session-tab'
import { parseWorkspaceKey } from '../../../shared/workspace-scope'
import type { AppState } from '@/store/types'

export type OrchestratorTabsState = Pick<
  AppState,
  'unifiedTabsByWorktree' | 'groupsByWorktree' | 'activeWorktreeId' | 'closeUnifiedTab'
>

function homeWorktreeId(workstream: Workstream): string {
  const scope = parseWorkspaceKey(workstream.home.workspaceKey)
  return scope?.type === 'worktree' ? scope.worktreeId : workstream.home.workspaceKey
}

/**
 * Closes the home workspace's chat tabs bound to the orchestrator session this restart replaced, so
 * each restart leaves one chat tab instead of a growing stack. The tab the user is looking at stays.
 */
export function closeSupersededOrchestratorTabs(
  state: OrchestratorTabsState,
  previous: Workstream,
  next: Workstream
): void {
  const previousSessionId = previous.orchestrator.agentSessionId
  if (!previousSessionId || previousSessionId === next.orchestrator.agentSessionId) {
    return
  }
  const worktreeId = homeWorktreeId(next)
  const focusedTabIds =
    state.activeWorktreeId === worktreeId
      ? new Set((state.groupsByWorktree[worktreeId] ?? []).map((group) => group.activeTabId))
      : new Set<string | null>()
  const superseded = (state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
    (tab) =>
      isStructuredTab(tab) && tab.entityId === previousSessionId && !focusedTabIds.has(tab.id)
  )
  for (const tab of superseded) {
    state.closeUnifiedTab(tab.id, { preserveWorktreeSelection: true })
  }
}
