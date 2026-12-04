import type { AppState } from '@/store/types'
import { hydrateWorkspaceActivityWindow } from '../../../../../shared/fork-workspace-activity-window/workspace-activity-window'
import {
  DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
  type WorkspaceViewActivityFilters
} from '../../../../../shared/fork-workspace-view-filters/workspace-view-activity-filters'
import {
  resolveEffectiveWorkspaceView,
  type EffectiveWorkspaceView,
  type WorkspaceViewState
} from '../../../../../shared/workspace-view/effective-workspace-view'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../../shared/workspace-view/workspace-row-filters'
import { BUILTIN_NEEDS_YOU_VIEW_ID } from '../../../../../shared/workspace-view/workspace-view-ui'
import {
  selectForkFilterChromeState,
  type ForkFilterChromeState
} from '../fork-workspace-activity-window/workspace-filter-chrome'
import {
  selectSidebarFilterState,
  sidebarWorkspaceRowFilters,
  type SidebarFilterState
} from '../sidebar-filter-actions'
import { selectNeedsYouSet } from '../workspace-attention/needs-you'
import {
  applyViewActivityFiltersToFilterState,
  applyViewFiltersToFilterState
} from './workspace-view-filter-overlay'
import { useWorkspaceViewWindowStore } from './workspace-view-window-store'

export type WindowSidebarFilterState = SidebarFilterState &
  ForkFilterChromeState & {
    onlyWorktreeKeys: ReadonlySet<string> | null
    showArchivedWorkspaces: boolean
  }

/**
 * The view this window shows, resolved from one store snapshot for callers outside React. Gives
 * what `useWindowWorkspaceView` gives, except tags pass through unswept: the deleted-tag sweep
 * needs the tag catalog, which the hook also lacks until it loads.
 */
export function resolveWindowWorkspaceViewFromState(
  state: AppState
): EffectiveWorkspaceView & { persisted: WorkspaceViewState } {
  const { activeViewId, drafts, showArchived } = useWorkspaceViewWindowStore.getState()
  const chrome = selectForkFilterChromeState(state)
  const { workspaceActivityWindow, workspaceActivityCustomDays } =
    hydrateWorkspaceActivityWindow(chrome)
  const activityFilters: WorkspaceViewActivityFilters = {
    activityWindow: workspaceActivityWindow,
    activityCustomDays: workspaceActivityCustomDays,
    hideCompletedReviewWorkspaces: chrome.hideCompletedReviewWorkspaces === true,
    hidePassingCheckWorkspaces: chrome.hidePassingCheckWorkspaces === true,
    hideArchivedWorkspaces: !showArchived
  }
  const persisted: WorkspaceViewState = {
    filters: sidebarWorkspaceRowFilters(selectSidebarFilterState(state)),
    activityFilters,
    groupBy: state.groupBy,
    sortBy: state.sortBy
  }
  const resolved = resolveEffectiveWorkspaceView(
    activeViewId,
    { ...persisted, savedViews: state.savedWorkspaceViews ?? [] },
    drafts
  )
  return { ...resolved, persisted }
}

/**
 * The sidebar's filter fields as this window shows them, from one store snapshot: the showing
 * view's filters and activity group over the store's fields, the Needs you membership, and the
 * archived toggle. Matches `useWindowFilterState` for the same snapshot.
 */
export function resolveWindowSidebarFilterStateFromState(
  state: AppState
): WindowSidebarFilterState {
  const view = resolveWindowWorkspaceViewFromState(state)
  const storeFilterState = selectSidebarFilterState(state)
  const { activityFilters } = view
  // Why All keeps the store's row fields: only the deleted-tag sweep can differ from them.
  const withView =
    view.kind === 'all'
      ? {
          ...applyViewActivityFiltersToFilterState(storeFilterState, activityFilters),
          workspaceTagFilter: view.filters.tags
        }
      : applyViewFiltersToFilterState(
          storeFilterState,
          view.kind === 'needs-you' ? NO_WORKSPACE_ROW_FILTERS : view.filters,
          view.kind === 'needs-you' ? DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS : activityFilters
        )
  return {
    ...withView,
    onlyWorktreeKeys:
      view.viewId === BUILTIN_NEEDS_YOU_VIEW_ID ? new Set(selectNeedsYouSet(state).keys()) : null,
    showArchivedWorkspaces: !activityFilters.hideArchivedWorkspaces
  }
}
