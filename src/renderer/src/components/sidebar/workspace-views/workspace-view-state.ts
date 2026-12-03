import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import { hydrateWorkspaceActivityWindow } from '../../../../../shared/fork-workspace-activity-window/workspace-activity-window'
import { workspaceHostScopeForVisibleHosts } from '../../../../../shared/workspace-view/workspace-host-visibility'
import {
  resolveEffectiveWorkspaceView,
  type EffectiveWorkspaceView,
  type WorkspaceViewState
} from '../../../../../shared/workspace-view/effective-workspace-view'
import {
  NO_WORKSPACE_ROW_FILTERS,
  type WorkspaceViewFilters
} from '../../../../../shared/workspace-view/workspace-row-filters'
import { normalizeTagName } from '../../../../../shared/worktree-tags/worktree-tag-types'
import type { NeedsYouEntry } from '../../../../../shared/workspace-view/needs-you'
import {
  BUILTIN_NEEDS_YOU_VIEW_ID,
  type SavedWorkspaceView
} from '../../../../../shared/workspace-view/workspace-view-ui'
import {
  DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
  type WorkspaceViewActivityFilters
} from '../../../../../shared/fork-workspace-view-filters/workspace-view-activity-filters'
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
import { useMergedTagCatalog, useTagCatalogLoaded } from '../worktree-tags/tag-catalog-store'
import { useWorkspaceViewWindowStore } from './workspace-view-window-store'

const NO_SAVED_VIEWS: readonly SavedWorkspaceView[] = []
const NO_NEEDS_YOU_MEMBERS: ReadonlyMap<string, NeedsYouEntry> = new Map()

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

/**
 * The tags a view filters on that no host lists any more. Only decided once the catalog has
 * loaded, so a tag is never called deleted just because its host has not answered yet.
 */
export function splitDeletedTagFilters(
  filters: WorkspaceViewFilters,
  knownTagKeys: ReadonlySet<string>,
  catalogLoaded: boolean
): { filters: WorkspaceViewFilters; deletedTags: string[] } {
  if (!catalogLoaded || filters.tags.every((tag) => knownTagKeys.has(normalizeTagName(tag)))) {
    return { filters, deletedTags: [] }
  }
  return {
    filters: {
      ...filters,
      tags: filters.tags.filter((tag) => knownTagKeys.has(normalizeTagName(tag)))
    },
    deletedTags: filters.tags.filter((tag) => !knownTagKeys.has(normalizeTagName(tag)))
  }
}

export type WindowWorkspaceView = EffectiveWorkspaceView & {
  /** Tag filters dropped because the tag no longer exists, for the filter line's note. */
  deletedTags: string[]
  /** The persisted view state this window would show on All, before any view is laid over it. */
  persisted: WorkspaceViewState
}

/** What this window shows: the persisted fields on All, a saved view plus its draft, or Needs you. */
export function useWindowWorkspaceView(): WindowWorkspaceView {
  const filterState = useAppStore(useShallow(selectSidebarFilterState))
  const groupBy = useAppStore((s) => s.groupBy)
  const sortBy = useAppStore((s) => s.sortBy)
  const savedViews = useAppStore((s) => s.savedWorkspaceViews ?? NO_SAVED_VIEWS)
  const activeViewId = useWorkspaceViewWindowStore((s) => s.activeViewId)
  const showArchived = useWorkspaceViewWindowStore((s) => s.showArchived)
  const drafts = useWorkspaceViewWindowStore((s) => s.drafts)
  const catalog = useMergedTagCatalog()
  const catalogLoaded = useTagCatalogLoaded()
  const knownTagKeys = useMemo(() => new Set(catalog.map((tag) => tag.key)), [catalog])
  const persistedFilters = useMemo(() => sidebarWorkspaceRowFilters(filterState), [filterState])
  const {
    workspaceActivityWindow,
    workspaceActivityCustomDays,
    hideCompletedReviewWorkspaces,
    hidePassingCheckWorkspaces
  } = useAppStore(useShallow(selectForkFilterChromeState))
  const persistedActivityFilters = useMemo<WorkspaceViewActivityFilters>(() => {
    const {
      workspaceActivityWindow: activityWindow,
      workspaceActivityCustomDays: activityCustomDays
    } = hydrateWorkspaceActivityWindow({ workspaceActivityWindow, workspaceActivityCustomDays })
    return {
      activityWindow,
      activityCustomDays,
      hideCompletedReviewWorkspaces: hideCompletedReviewWorkspaces === true,
      hidePassingCheckWorkspaces: hidePassingCheckWorkspaces === true,
      hideArchivedWorkspaces: !showArchived
    }
  }, [
    hideCompletedReviewWorkspaces,
    hidePassingCheckWorkspaces,
    showArchived,
    workspaceActivityCustomDays,
    workspaceActivityWindow
  ])

  return useMemo(() => {
    const persisted: WorkspaceViewState = {
      filters: persistedFilters,
      activityFilters: persistedActivityFilters,
      groupBy,
      sortBy
    }
    const resolved = resolveEffectiveWorkspaceView(
      activeViewId,
      { ...persisted, savedViews },
      drafts
    )
    const { filters, deletedTags } = splitDeletedTagFilters(
      resolved.filters,
      knownTagKeys,
      catalogLoaded
    )
    return { ...resolved, filters, deletedTags, persisted }
  }, [
    activeViewId,
    catalogLoaded,
    drafts,
    groupBy,
    knownTagKeys,
    persistedActivityFilters,
    persistedFilters,
    savedViews,
    sortBy
  ])
}

/**
 * The list model's filter state for this window: the store's fields with the showing view's
 * filters over them, plus the Needs you membership and the archived toggle.
 */
export function useWindowFilterState<State extends SidebarFilterState & ForkFilterChromeState>(
  storeFilterState: State,
  view: WindowWorkspaceView
): State &
  ForkFilterChromeState & {
    onlyWorktreeKeys?: ReadonlySet<string> | null
    showArchivedWorkspaces?: boolean
  } {
  // Why only in Needs you: the set reads agent, PR and ask state, which no other view needs.
  const needsYou = useAppStore((s) =>
    view.kind === 'needs-you' ? selectNeedsYouSet(s) : NO_NEEDS_YOU_MEMBERS
  )
  const { activityFilters } = view
  return useMemo(() => {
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
      onlyWorktreeKeys: view.viewId === BUILTIN_NEEDS_YOU_VIEW_ID ? new Set(needsYou.keys()) : null,
      showArchivedWorkspaces: !activityFilters.hideArchivedWorkspaces
    }
  }, [activityFilters, needsYou, storeFilterState, view.filters, view.kind, view.viewId])
}
