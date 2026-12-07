import { workspaceHostScopeForVisibleHosts } from '../../../../../shared/workspace-view/workspace-host-visibility'
import type { WorkspaceViewFilters } from '../../../../../shared/workspace-view/workspace-row-filters'
import type { WorkspaceViewActivityFilters } from '../../../../../shared/fork-workspace-view-filters/workspace-view-activity-filters'
import type { ForkFilterChromeState } from '../fork-workspace-activity-window/workspace-filter-chrome'
import type { SidebarFilterState } from '../sidebar-filter-actions'

/** The sidebar's activity window and review-flag fields with one view's activity group laid over them. */
export function applyViewActivityFiltersToFilterState<State extends ForkFilterChromeState>(
  state: State,
  activityFilters: WorkspaceViewActivityFilters
): State {
  return {
    ...state,
    workspaceActivityWindow: activityFilters.activityWindow,
    workspaceActivityCustomDays: activityFilters.activityCustomDays,
    hideCompletedReviewWorkspaces: activityFilters.hideCompletedReviewWorkspaces,
    hidePassingCheckWorkspaces: activityFilters.hidePassingCheckWorkspaces
  }
}

/** The sidebar's filter fields with one view's filters and activity group laid over them. */
export function applyViewFiltersToFilterState<
  State extends SidebarFilterState & ForkFilterChromeState
>(
  state: State,
  filters: WorkspaceViewFilters,
  activityFilters: WorkspaceViewActivityFilters
): State {
  return {
    ...applyViewActivityFiltersToFilterState(state, activityFilters),
    showSleepingWorkspaces: !filters.hideSleepingWorkspaces,
    alwaysShowDefaultBranchWorkspace: filters.alwaysShowDefaultBranchWorkspace,
    hideDefaultBranchWorkspace: filters.hideDefaultBranchWorkspace,
    hideAutomationGeneratedWorkspaces: filters.hideAutomationGeneratedWorkspaces,
    hideCliCreatedWorkspaces: filters.hideCliCreatedWorkspaces,
    hideDetachedHeadWorkspaces: filters.hideDetachedHeadWorkspaces,
    hideWorkspacesFromOtherDevices: filters.hideWorkspacesFromOtherDevices,
    filterRepoIds: filters.filterRepoIds,
    visibleWorkspaceHostIds: filters.visibleHostIds,
    workspaceHostScope: workspaceHostScopeForVisibleHosts(
      filters.visibleHostIds,
      state.workspaceHostScope ?? 'all'
    ),
    workspaceTagFilter: filters.tags
  }
}
