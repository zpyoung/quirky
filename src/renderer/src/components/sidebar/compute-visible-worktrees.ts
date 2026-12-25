import type { Repo } from '../../../../shared/repo-types'
import { indexHiddenProjects } from '../../../../shared/hidden-projects'
import type { TerminalTab } from '../../../../shared/terminal-tab-types'
import type { WorktreeLineage } from '../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { ExecutionHostId, ExecutionHostScope } from '../../../../shared/execution-host'
import type { WorkspaceTagReader } from '../../../../shared/worktree-tags/inherited-tags'
import { getIndexedAllWorktrees } from '@/store/worktree-repo-index'
import { selectVisibleSidebarWorktrees } from '../../../../shared/sidebar-list/visible-worktrees'
import { buildDesktopWorkspaceRowFactReader } from './desktop-workspace-row-facts'
import { sidebarWorkspaceRowFilters } from './sidebar-filter-actions'
import { getLineageAncestorIndex, getSortedWorktreeRankIndex } from './visible-worktree-indexes'
import { withForkWorkspaceRowFacts } from './fork-workspace-activity-window/fork-workspace-row-facts'
import type { WorkspaceActivityFilterContext } from './fork-workspace-activity-window/workspace-activity-filter'
import type { WorkspaceReviewFilterContext } from './fork-workspace-review-filters/workspace-review-filter'

// Why its own module: the store's attention slice asks it without an import cycle. The filter
// rules live in the shared builder; this binds them to the window's store index and activity facts.

export type VisibleWorktreeOptions = {
  filterRepoIds: readonly string[]
  showSleepingWorkspaces: boolean
  tabsByWorktree: Record<string, Pick<TerminalTab, 'id'>[]> | null
  ptyIdsByTabId: Record<string, string[]> | null
  browserTabsByWorktree?: Record<string, { id: string }[]> | null
  worktreeIdsWithLiveAgent: ReadonlySet<string>
  worktreeIdsWithStructuredChat?: ReadonlySet<string>
  hideDefaultBranchWorkspace: boolean
  hideAutomationGeneratedWorkspaces: boolean
  hideCliCreatedWorkspaces: boolean
  hideDetachedHeadWorkspaces: boolean
  hideWorkspacesFromOtherDevices: boolean
  pairedDeviceIdsByEnvironment: ReadonlyMap<string, string>
  alwaysShowDefaultBranchWorkspace?: boolean
  repoMap: Map<string, Repo>
  workspaceHostScope: ExecutionHostScope
  visibleWorkspaceHostIds?: readonly ExecutionHostId[] | null
  defaultHostId: ExecutionHostId
  worktreeLineageById: Record<string, WorktreeLineage>
  injectLineageAncestors?: boolean
  preserveLineageParentOrder?: boolean
  forcedVisibleWorktreeIds?: readonly string[]
  repos?: readonly Repo[]
  workspaceTagFilter?: readonly string[]
  workspaceTags?: WorkspaceTagReader
  showArchivedWorkspaces?: boolean
  onlyWorktreeKeys?: ReadonlySet<string> | null
  workspaceActivity?: WorkspaceActivityFilterContext
  workspaceReview?: WorkspaceReviewFilterContext
  /** The sorted keys are host identities (the stamp sort's), not bare ids, so a same-id pair keeps two ranks. */
  sortedByHostIdentity?: boolean
  /** Exempt from the sleeping sweep only; unlike forcedVisibleWorktreeIds, every other filter still applies. */
  sleepingSweepExemptWorktreeIds?: ReadonlySet<string>
}

export function computeVisibleWorktrees(
  worktreesByRepo: Record<string, Worktree[]>,
  sortedKeys: readonly string[],
  options: VisibleWorktreeOptions
): Worktree[] {
  // Needs you shows its whole set, so the global activity and review filters do not narrow it.
  const opts: VisibleWorktreeOptions =
    options.onlyWorktreeKeys != null
      ? { ...options, workspaceActivity: undefined, workspaceReview: undefined }
      : options
  const rankByKey = getSortedWorktreeRankIndex(sortedKeys)
  const keyOf = opts.sortedByHostIdentity
    ? getWorktreeHostIdentity
    : (worktree: Worktree) => worktree.id
  const hiddenProjects = indexHiddenProjects(
    opts.repos ?? opts.repoMap.values(),
    opts.defaultHostId
  )
  const filterRepoIds = hiddenProjects.filterIds(opts.filterRepoIds)
  return selectVisibleSidebarWorktrees({
    rows: getIndexedAllWorktrees(worktreesByRepo),
    ancestorByIdentity: getLineageAncestorIndex(worktreesByRepo),
    rankOf: (worktree) => rankByKey.get(keyOf(worktree)),
    filters: sidebarWorkspaceRowFilters({ ...opts, filterRepoIds }),
    facts: {
      ...withForkWorkspaceRowFacts(buildDesktopWorkspaceRowFactReader(opts), opts),
      isInHiddenProject: hiddenProjects.isHidden
    },
    worktreeLineageById: opts.worktreeLineageById,
    filterRepoIds,
    injectLineageAncestors: opts.injectLineageAncestors,
    preserveLineageParentOrder: opts.preserveLineageParentOrder,
    forcedVisibleWorktreeIds: opts.forcedVisibleWorktreeIds
  })
}

export function computeVisibleWorktreeIds(
  worktreesByRepo: Record<string, Worktree[]>,
  sortedKeys: readonly string[],
  opts: VisibleWorktreeOptions
): string[] {
  return computeVisibleWorktrees(worktreesByRepo, sortedKeys, opts).map((worktree) => worktree.id)
}
