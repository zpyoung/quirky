import { useEffect } from 'react'
import type { ExecutionHostId } from '../../../../shared/execution-host'
import { useAppStore } from '@/store'
import { installWindowVisibilityInterval } from '@/lib/window-visibility-interval'
import { findUniqueWorktreeById } from '@/store/github/worktree-refresh'
import { getGitHubRepoLookupIndex } from '@/store/slices/github-repo-lookup-index'
import { isWorkspaceSpaceWindow } from './workspace-space-open-change'

/** Re-reads the worktree's current linked issue in this window's store; fresh-gated by fetchIssue. */
export function refreshLinkedIssueForWorktree(
  worktreeId: string,
  executionHostId?: ExecutionHostId
): void {
  const state = useAppStore.getState()
  const worktree = findUniqueWorktreeById(state, worktreeId, executionHostId)
  const repo = worktree ? getGitHubRepoLookupIndex(state.repos).findById(worktree.repoId) : null
  const issueNumber = worktree?.linkedIssue
  if (repo && issueNumber) {
    void state.fetchIssue(repo.path, issueNumber, { repoId: repo.id })
  }
}

/** Mounted only inside an open decision hover: that hover owns its linked issue's freshness. */
export function WorkspaceSpaceIssueFreshness({
  worktreeId,
  executionHostId,
  issueCacheKey
}: {
  worktreeId: string
  executionHostId?: ExecutionHostId
  // Why a prop: the row projection already resolves it per snapshot; re-resolving here would rescan the catalog.
  issueCacheKey: string | null
}): null {
  useEffect(() => {
    if (!issueCacheKey) {
      return
    }
    // Why: the separate Space window shows the main window's published issueCache, so the main window does the read.
    const isSpaceWindow = isWorkspaceSpaceWindow()
    return installWindowVisibilityInterval({
      run: () =>
        isSpaceWindow
          ? void window.api.workspaceSpace
              .requestIssueRefresh?.(worktreeId, executionHostId)
              .catch(() => {})
          : refreshLinkedIssueForWorktree(worktreeId, executionHostId),
      intervalMs: 5 * 60_000
    })
  }, [issueCacheKey, worktreeId, executionHostId])
  return null
}
