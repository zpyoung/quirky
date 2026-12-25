import type { Repo } from '../../../../shared/repo-types'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  getSettingsFocusedExecutionHostId
} from '../../../../shared/execution-host'
import { getWorktreeIdsWithLiveAgent } from '@/lib/worktree-activity-state'
import type { AppState } from '@/store/types'
import { getWorktreeIdsWithStructuredChat } from './visible-worktree-activity-inputs'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  getPairedDeviceIdsByEnvironment
} from '../../../../shared/workspace-creator-visibility'
import type { VisibleWorktreeOptions } from './compute-visible-worktrees'
import { selectWorkspaceActivityFilterInputs } from './fork-workspace-activity-window/workspace-activity-filter-context'
import { selectInheritedTagIndex } from './worktree-tags/inherited-tag-index'
import { hydrateWorkspaceActivityWindow } from '../../../../shared/fork-workspace-activity-window/workspace-activity-window'
import type { WorkspaceReviewFilterContext } from './fork-workspace-review-filters/workspace-review-filter'
import {
  resolveWindowSidebarFilterStateFromState,
  resolveWindowWorkspaceViewFromState
} from './workspace-views/workspace-view-window-resolution'

/**
 * Read the store into the filter inputs `computeVisibleWorktrees` decides from.
 *
 * Why separate from the filter itself: this is the only part of the pipeline that touches the
 * store, so keeping it here leaves the filter a pure function of its options — which is what lets
 * the sidebar, Cmd+J and the Cmd+1–9 handler all reuse it without a React render. The filter
 * fields are the ones this window's active view shows, not the global settings.
 */
export function buildVisibleWorktreeOptionsFromState(
  state: AppState,
  repoMap: Map<string, Repo>
): VisibleWorktreeOptions {
  const filters = resolveWindowSidebarFilterStateFromState(state)
  const { workspaceActivityWindow, workspaceActivityCustomDays } =
    hydrateWorkspaceActivityWindow(filters)
  const hideCompletedReviewWorkspaces = filters.hideCompletedReviewWorkspaces === true
  const hidePassingCheckWorkspaces = filters.hidePassingCheckWorkspaces === true
  const reviewActive = hideCompletedReviewWorkspaces || hidePassingCheckWorkspaces
  const workspaceReview: WorkspaceReviewFilterContext = {
    hideCompletedReviewWorkspaces,
    hidePassingCheckWorkspaces,
    prCache: reviewActive ? state.prCache : null,
    hostedReviewCache: reviewActive ? state.hostedReviewCache : null
  }
  return {
    filterRepoIds: filters.filterRepoIds,
    showSleepingWorkspaces: filters.showSleepingWorkspaces,
    tabsByWorktree: state.tabsByWorktree,
    ptyIdsByTabId: state.ptyIdsByTabId,
    browserTabsByWorktree: state.browserTabsByWorktree,
    worktreeIdsWithLiveAgent: getWorktreeIdsWithLiveAgent(
      state.agentStatusByPaneKey,
      state.tabsByWorktree,
      Date.now()
    ),
    worktreeIdsWithStructuredChat: getWorktreeIdsWithStructuredChat(
      state.unifiedTabsByWorktree,
      state.structuredChatSleptAtByPaneKey
    ),
    hideDefaultBranchWorkspace: filters.hideDefaultBranchWorkspace,
    hideAutomationGeneratedWorkspaces: filters.hideAutomationGeneratedWorkspaces,
    hideCliCreatedWorkspaces: filters.hideCliCreatedWorkspaces,
    hideDetachedHeadWorkspaces: filters.hideDetachedHeadWorkspaces,
    hideWorkspacesFromOtherDevices: filters.hideWorkspacesFromOtherDevices,
    pairedDeviceIdsByEnvironment: filters.hideWorkspacesFromOtherDevices
      ? getPairedDeviceIdsByEnvironment(
          state.runtimeEnvironments,
          state.runtimeStatusByEnvironmentId
        )
      : EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
    alwaysShowDefaultBranchWorkspace: filters.alwaysShowDefaultBranchWorkspace,
    workspaceTagFilter: filters.workspaceTagFilter,
    workspaceTags: selectInheritedTagIndex(state),
    repoMap,
    repos: state.repos,
    workspaceActivity: {
      ...selectWorkspaceActivityFilterInputs(state),
      workspaceActivityWindow,
      workspaceActivityCustomDays,
      now: Date.now()
    },
    workspaceReview,
    showArchivedWorkspaces: filters.showArchivedWorkspaces,
    onlyWorktreeKeys: filters.onlyWorktreeKeys,
    workspaceHostScope: filters.workspaceHostScope ?? ALL_EXECUTION_HOSTS_SCOPE,
    visibleWorkspaceHostIds: filters.visibleWorkspaceHostIds,
    defaultHostId: getSettingsFocusedExecutionHostId(state.settings),
    worktreeLineageById: state.worktreeLineageById,
    preserveLineageParentOrder: resolveWindowWorkspaceViewFromState(state).sortBy === 'manual'
  }
}
