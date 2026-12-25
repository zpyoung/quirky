import {
  activeWorkspaceRowFilterKeys,
  changedWorkspaceRowFilters,
  NO_WORKSPACE_ROW_FILTERS,
  type WorkspaceViewFilters
} from './workspace-row-filters'
import {
  DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
  isWorkspaceViewActivityFiltersActive,
  normalizeWorkspaceViewActivityFilters,
  workspaceViewActivityFiltersDiffer,
  type WorkspaceViewActivityFilters
} from '../fork-workspace-view-filters/workspace-view-activity-filters'
import {
  ALL_WORKSPACE_VIEW_ID,
  BUILTIN_NEEDS_YOU_VIEW_ID,
  type SavedWorkspaceView,
  type WorkspaceViewGroupBy,
  type WorkspaceViewSortBy
} from './workspace-view-ui'

/** What a view decides about the list; card layout is panel-wide and never part of it. */
export type WorkspaceViewState = {
  filters: WorkspaceViewFilters
  activityFilters: WorkspaceViewActivityFilters
  groupBy: WorkspaceViewGroupBy
  sortBy: WorkspaceViewSortBy
}

/** The edits a window holds on a saved view that it has not saved. */
export type WorkspaceViewDraft = Partial<WorkspaceViewState>

export type EffectiveWorkspaceView = WorkspaceViewState & {
  /** The view actually showing; a window pointing at a deleted view shows All. */
  viewId: string
  kind: 'all' | 'needs-you' | 'saved'
  isChanged: boolean
  canSave: boolean
}

/** Without `activityFilters` (the phone) All resolves to the defaults. */
export type PersistedWorkspaceViewInputs = Omit<WorkspaceViewState, 'activityFilters'> & {
  activityFilters?: WorkspaceViewActivityFilters
  savedViews: readonly SavedWorkspaceView[]
}

/** A saved view's activity group; a view saved before it existed reads as the defaults. */
export function savedViewActivityFilters(view: SavedWorkspaceView): WorkspaceViewActivityFilters {
  return (
    view.activityFilters ??
    normalizeWorkspaceViewActivityFilters(undefined, view.filters.hideSleepingWorkspaces)
  )
}

function viewStatesDiffer(left: WorkspaceViewState, right: WorkspaceViewState): boolean {
  return (
    left.groupBy !== right.groupBy ||
    left.sortBy !== right.sortBy ||
    workspaceViewActivityFiltersDiffer(left.activityFilters, right.activityFilters) ||
    Object.keys(changedWorkspaceRowFilters(left.filters, right.filters)).length > 0
  )
}

/**
 * The filter, group and sort a window shows. On All the persisted fields apply and only filters
 * count as a change, so grouping and sort edits keep persisting as they always have. Needs you
 * takes All's group and sort with no filters, because its membership is the fixed predicate.
 */
export function resolveEffectiveWorkspaceView(
  windowViewId: string,
  persisted: PersistedWorkspaceViewInputs,
  drafts: Readonly<Record<string, WorkspaceViewDraft | undefined>>
): EffectiveWorkspaceView {
  if (windowViewId === BUILTIN_NEEDS_YOU_VIEW_ID) {
    return {
      viewId: BUILTIN_NEEDS_YOU_VIEW_ID,
      kind: 'needs-you',
      filters: NO_WORKSPACE_ROW_FILTERS,
      activityFilters: DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
      groupBy: persisted.groupBy,
      sortBy: persisted.sortBy,
      isChanged: false,
      canSave: false
    }
  }
  const saved = persisted.savedViews.find((view) => view.id === windowViewId)
  if (!saved) {
    const activityFilters = persisted.activityFilters ?? DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS
    return {
      viewId: ALL_WORKSPACE_VIEW_ID,
      kind: 'all',
      filters: persisted.filters,
      activityFilters,
      groupBy: persisted.groupBy,
      sortBy: persisted.sortBy,
      isChanged:
        activeWorkspaceRowFilterKeys(persisted.filters).length > 0 ||
        isWorkspaceViewActivityFiltersActive(activityFilters),
      canSave: false
    }
  }
  const draft = drafts[saved.id]
  const savedState: WorkspaceViewState = {
    filters: saved.filters,
    activityFilters: savedViewActivityFilters(saved),
    groupBy: saved.groupBy,
    sortBy: saved.sortBy
  }
  const effective: WorkspaceViewState = {
    filters: draft?.filters ?? saved.filters,
    activityFilters: draft?.activityFilters ?? savedState.activityFilters,
    groupBy: draft?.groupBy ?? saved.groupBy,
    sortBy: draft?.sortBy ?? saved.sortBy
  }
  const isChanged = viewStatesDiffer(effective, savedState)
  return { viewId: saved.id, kind: 'saved', ...effective, isChanged, canSave: isChanged }
}
