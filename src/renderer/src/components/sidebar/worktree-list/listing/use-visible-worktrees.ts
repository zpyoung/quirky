import { useMemo } from 'react'
import { QUIRKY_SIDEBAR_INPUTS_IS_MAIN } from '../../../../../../shared/sidebar-inputs-switch'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../../../shared/repo-types'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host'
import { computeVisibleWorktrees, type VisibleWorktreeOptions } from '../../visible-worktrees'
import { computeActivityVisibility } from '../../fork-workspace-activity-window/compute-activity-visibility'
import { useWorkspaceActivityFilter } from '../../fork-workspace-activity-window/use-workspace-activity-filter'
import { useWorkspaceReviewFilter } from '../../fork-workspace-review-filters/use-workspace-review-filter'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  getPairedDeviceIdsByEnvironment
} from '../../../../../../shared/workspace-creator-visibility'
import type { SortBy } from '../../../../../../shared/sidebar-list/smart-sort'
import type { SidebarWorktreeFilters } from './use-filters'
import { useInheritedTagIndex } from '../../worktree-tags/use-inherited-tag-index'
import { useReusedArrayIdentity } from './use-reused-array-identity'
import { useSleepingSweepInputs } from './use-sleeping-sweep-inputs'

// Applies every sidebar filter to the sorted id stream. Flatten/filter/sort goes through the
// shared utility so card order matches Cmd+1–9 numbering.
export function useVisibleSidebarWorktrees(args: {
  filterState: SidebarWorktreeFilters['filterState']
  sortBy: SortBy
  sortedIds: string[]
  repoMap: Map<string, Repo>
  worktreeLineageById: Record<string, WorktreeLineage>
  /** False for a surface without nesting, which lists only the rows the filters keep. */
  injectLineageAncestors?: boolean
  /** Pre-derived focused host; the whole `settings` object would re-key this
   *  423-workspace scan on every unrelated settings write. */
  defaultHostId: ExecutionHostId
  agentSendTargetWorktreeId: string | null
}) {
  const { filterState, sortBy, sortedIds, repoMap, worktreeLineageById, defaultHostId } = args
  const {
    showSleepingWorkspaces,
    filterRepoIds,
    hideDefaultBranchWorkspace,
    hideAutomationGeneratedWorkspaces,
    hideCliCreatedWorkspaces,
    hideDetachedHeadWorkspaces,
    hideWorkspacesFromOtherDevices,
    alwaysShowDefaultBranchWorkspace,
    visibleWorkspaceHostIds,
    workspaceHostScope,
    workspaceTagFilter,
    showArchivedWorkspaces,
    onlyWorktreeKeys
  } = filterState
  const workspaceActivity = useWorkspaceActivityFilter(filterState)
  const workspaceReview = useWorkspaceReviewFilter(filterState)
  const worktreesByRepo = useAppStore((s) => s.worktreesByRepo)
  const repos = useAppStore((s) => s.repos)
  const workspaceTags = useInheritedTagIndex()
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  const runtimeStatusByEnvironmentId = useAppStore((s) => s.runtimeStatusByEnvironmentId)
  const pairedDeviceIdsByEnvironment = useMemo(
    () =>
      hideWorkspacesFromOtherDevices
        ? getPairedDeviceIdsByEnvironment(runtimeEnvironments, runtimeStatusByEnvironmentId)
        : EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
    [hideWorkspacesFromOtherDevices, runtimeEnvironments, runtimeStatusByEnvironmentId]
  )

  const sleepingSweepInputs = useSleepingSweepInputs({
    enabled: !showSleepingWorkspaces,
    readTabMaps: !showSleepingWorkspaces || sortBy === 'smart'
  })

  const recomputedVisibleWorktrees = useMemo(() => {
    const options: VisibleWorktreeOptions = {
      filterRepoIds,
      showSleepingWorkspaces,
      ...sleepingSweepInputs,
      hideDefaultBranchWorkspace,
      hideAutomationGeneratedWorkspaces,
      hideCliCreatedWorkspaces,
      hideDetachedHeadWorkspaces,
      hideWorkspacesFromOtherDevices,
      pairedDeviceIdsByEnvironment,
      alwaysShowDefaultBranchWorkspace,
      workspaceTagFilter,
      workspaceTags,
      showArchivedWorkspaces,
      onlyWorktreeKeys,
      repoMap,
      repos,
      workspaceHostScope,
      visibleWorkspaceHostIds,
      defaultHostId,
      workspaceActivity,
      workspaceReview,
      worktreeLineageById,
      injectLineageAncestors: args.injectLineageAncestors,
      preserveLineageParentOrder: sortBy === 'manual',
      // Switch point: the stamp sort ranks by host identity (use-sort-order.ts).
      sortedByHostIdentity: QUIRKY_SIDEBAR_INPUTS_IS_MAIN,
      forcedVisibleWorktreeIds: args.agentSendTargetWorktreeId
        ? [args.agentSendTargetWorktreeId]
        : undefined
    }
    return computeActivityVisibility(options, (nextOptions) =>
      computeVisibleWorktrees(worktreesByRepo, sortedIds, nextOptions)
    )
  }, [
    args.agentSendTargetWorktreeId,
    args.injectLineageAncestors,
    sleepingSweepInputs,
    filterRepoIds,
    showSleepingWorkspaces,
    hideDefaultBranchWorkspace,
    hideAutomationGeneratedWorkspaces,
    hideCliCreatedWorkspaces,
    hideDetachedHeadWorkspaces,
    hideWorkspacesFromOtherDevices,
    alwaysShowDefaultBranchWorkspace,
    workspaceTagFilter,
    workspaceTags,
    showArchivedWorkspaces,
    onlyWorktreeKeys,
    workspaceHostScope,
    visibleWorkspaceHostIds,
    defaultHostId,
    repoMap,
    repos,
    workspaceActivity,
    workspaceReview,
    sortedIds,
    sortBy,
    worktreeLineageById,
    worktreesByRepo,
    pairedDeviceIdsByEnvironment
  ])
  // Why: agentStatusEpoch bumps recompute this memo even when membership and
  // order are unchanged; keeping the previous identity stops the whole
  // rows/sectionRows/renderedWorktrees chain from churning per epoch.
  const visibleWorktrees = useReusedArrayIdentity(recomputedVisibleWorktrees.worktrees)

  return {
    visibleWorktrees,
    activityHiddenCount: recomputedVisibleWorktrees.activityHiddenCount,
    pairedDeviceIdsByEnvironment
  }
}
