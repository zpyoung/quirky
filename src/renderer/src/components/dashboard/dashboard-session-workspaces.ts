import type { AppState } from '@/store/types'
import type { Repo } from '../../../../shared/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  getWorktreePathBasenameFromId,
  splitWorktreeIdForFilesystem
} from '../../../../shared/worktree/id'
import { getRepoExecutionHostId } from '../../../../shared/execution-host'
import { selectLiveAgentWorktreeIds } from '../sidebar/worktree-agent-row-selectors'

export type DashboardSessionWorkspaceState = Pick<
  AppState,
  | 'tabsByWorktree'
  | 'agentStatusByPaneKey'
  | 'retainedAgentsByPaneKey'
  | 'migrationUnsupportedByPtyId'
> &
  Partial<Pick<AppState, 'unifiedTabsByWorktree'>>

/** Session-backed workspace ids, independent of sidebar visibility and agent status updates. */
export function dashboardSessionWorkspaceIds(state: DashboardSessionWorkspaceState): string[] {
  const ids = new Set<string>()
  for (const [worktreeId, tabs] of Object.entries(state.tabsByWorktree ?? {})) {
    if (tabs.length > 0) {
      ids.add(worktreeId)
    }
  }
  for (const [worktreeId, tabs] of Object.entries(state.unifiedTabsByWorktree ?? {})) {
    if (tabs.some((tab) => tab.contentType === 'agent-session')) {
      ids.add(worktreeId)
    }
  }
  for (const worktreeId of selectLiveAgentWorktreeIds(state)) {
    ids.add(worktreeId)
  }
  for (const retained of Object.values(state.retainedAgentsByPaneKey ?? {})) {
    ids.add(retained.worktreeId)
  }
  return [...ids]
}

/** Presentation-only locator for a running session before its checkout inventory arrives. */
export function dashboardSessionWorktree(repo: Repo, worktreeId: string): Worktree | null {
  const parsed = splitWorktreeIdForFilesystem(worktreeId)
  const displayName = getWorktreePathBasenameFromId(worktreeId)
  if (
    !parsed ||
    parsed.repoId !== repo.id ||
    !parsed.worktreePath.startsWith('/') ||
    !displayName
  ) {
    return null
  }
  return {
    id: worktreeId,
    repoId: repo.id,
    path: parsed.worktreePath,
    hostId: getRepoExecutionHostId(repo),
    displayName,
    head: '',
    branch: '',
    isBare: false,
    isMainWorktree: parsed.worktreePath === repo.path,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
}
