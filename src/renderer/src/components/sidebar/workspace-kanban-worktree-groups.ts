import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition,
  Worktree
} from '../../../../shared/worktree/types'
import type { SortBy } from '../../../../shared/sidebar-list/smart-sort'
import { compareSmartStamps } from '../../../../shared/sidebar-list/stamp-order'
import {
  getWorkspaceKanbanReviewStatus,
  type WorkspaceKanbanReviewContext
} from './workspace-kanban-review-status'
import { getWorkspaceStatus } from './workspace-status'
import { compareWorktreeDisplayName } from '@/lib/worktree-display-name-order'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'

function sortBoardWorktrees(a: Worktree, b: Worktree): number {
  return b.lastActivityAt - a.lastActivityAt || compareWorktreeDisplayName(a, b)
}

function sortManualBoardWorktrees(a: Worktree, b: Worktree): number {
  return (
    (b.manualOrder ?? b.sortOrder) - (a.manualOrder ?? a.sortOrder) ||
    compareWorktreeDisplayName(a, b)
  )
}

export function groupWorkspaceKanbanWorktrees(params: {
  worktrees: readonly Worktree[]
  visibleWorktreeIds: ReadonlySet<string>
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  sortBy: SortBy
  reviewContext?: WorkspaceKanbanReviewContext
}): Map<WorkspaceStatus, Worktree[]> {
  const { worktrees, visibleWorktreeIds, workspaceStatuses, sortBy, reviewContext } = params
  const grouped = new Map<WorkspaceStatus, Worktree[]>(
    workspaceStatuses.map((status) => [status.id, []])
  )

  for (const worktree of worktrees) {
    if (!visibleWorktreeIds.has(getWorktreeHostIdentity(worktree))) {
      continue
    }
    const status = reviewContext
      ? getWorkspaceKanbanReviewStatus(worktree, workspaceStatuses, reviewContext)
      : getWorkspaceStatus(worktree, workspaceStatuses)
    grouped.get(status)!.push(worktree)
  }

  for (const items of grouped.values()) {
    items.sort(
      sortBy === 'manual'
        ? sortManualBoardWorktrees
        : (a, b) =>
            Number(b.isPinned) - Number(a.isPinned) ||
            (sortBy === 'smart' ? compareSmartStamps(a, b) : sortBoardWorktrees(a, b)) ||
            compareWorktreeDisplayName(a, b)
    )
  }
  return grouped
}
