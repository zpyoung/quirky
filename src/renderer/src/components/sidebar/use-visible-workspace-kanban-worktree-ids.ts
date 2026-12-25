import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { getSettingsFocusedExecutionHostId } from '../../../../shared/execution-host'
import type { Repo } from '../../../../shared/repo-types'
import type { SortBy } from '../../../../shared/sidebar-list/smart-sort'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { WorktreeLineage } from '../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { SidebarWorktreeFilters } from './worktree-list/listing/use-filters'
import { useVisibleSidebarWorktrees } from './worktree-list/listing/use-visible-worktrees'

const NO_LINEAGE: Record<string, WorktreeLineage> = {}

/** The workspaces the sidebar's own filters keep, by host identity, minus its nesting-only parents. */
export function useVisibleWorkspaceKanbanWorktreeIds({
  allWorktrees,
  repoMap,
  filterState,
  sortBy
}: {
  allWorktrees: readonly Worktree[]
  repoMap: Map<string, Repo>
  filterState: SidebarWorktreeFilters['filterState']
  sortBy: SortBy
}): { visibleWorktreeIds: ReadonlySet<string>; activityHiddenCount: number } {
  const defaultHostId = useAppStore((s) => getSettingsFocusedExecutionHostId(s.settings))
  const sortedIds = useMemo(() => allWorktrees.map((worktree) => worktree.id), [allWorktrees])
  const { visibleWorktrees, activityHiddenCount } = useVisibleSidebarWorktrees({
    filterState,
    sortBy,
    sortedIds,
    repoMap,
    worktreeLineageById: NO_LINEAGE,
    // Why: the board has no nesting, so a parent pulled in for its child would read as a match.
    injectLineageAncestors: false,
    defaultHostId,
    agentSendTargetWorktreeId: null
  })
  const visibleWorktreeIds = useMemo(
    () => new Set(visibleWorktrees.map(getWorktreeHostIdentity)),
    [visibleWorktrees]
  )
  return { visibleWorktreeIds, activityHiddenCount }
}
