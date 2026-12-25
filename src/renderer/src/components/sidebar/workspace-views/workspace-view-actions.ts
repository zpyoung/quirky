import { useAppStore } from '@/store'
import {
  DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
  syncHideSleepingToActivityWindow
} from '../../../../../shared/fork-workspace-view-filters/workspace-view-activity-filters'
import { createBrowserUuid } from '@/lib/browser-uuid'
import {
  ALL_WORKSPACE_VIEW_ID,
  BUILTIN_NEEDS_YOU_VIEW_ID,
  SAVED_VIEW_NAME_MAX,
  type SavedWorkspaceView
} from '../../../../../shared/workspace-view/workspace-view-ui'
import {
  NO_WORKSPACE_ROW_FILTERS,
  type WorkspaceRowFilters
} from '../../../../../shared/workspace-view/workspace-row-filters'
import type { WorkspaceViewDraft } from '../../../../../shared/workspace-view/effective-workspace-view'
import {
  applySidebarFilterPatch,
  clearSidebarFilters,
  selectSidebarFilterState
} from '../sidebar-filter-actions'
import type { WindowWorkspaceView } from './workspace-view-state'
import { useWorkspaceViewWindowStore } from './workspace-view-window-store'

function windowStore() {
  return useWorkspaceViewWindowStore.getState()
}

export function switchWorkspaceView(viewId: string): void {
  windowStore().setActiveViewId(viewId)
}

/** Clears every filter the window is showing: All's stored filters, or a saved view's draft. */
export function clearWindowViewFilters(
  view: Pick<
    WindowWorkspaceView,
    'kind' | 'viewId' | 'filters' | 'activityFilters' | 'groupBy' | 'sortBy'
  >
): void {
  if (view.kind === 'needs-you') {
    return
  }
  if (view.kind === 'all') {
    const state = useAppStore.getState()
    clearSidebarFilters(selectSidebarFilterState(state), state)
    windowStore().setShowArchived(false)
    return
  }
  windowStore().setDraft(view.viewId, {
    filters: NO_WORKSPACE_ROW_FILTERS,
    activityFilters: DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
    groupBy: view.groupBy,
    sortBy: view.sortBy
  })
}

/** Resets one filter on the window's showing view, leaving the others. */
export function clearOneWindowViewFilter(
  view: Pick<
    WindowWorkspaceView,
    'kind' | 'viewId' | 'filters' | 'activityFilters' | 'groupBy' | 'sortBy'
  >,
  key: keyof WorkspaceRowFilters
): void {
  if (view.kind === 'needs-you') {
    return
  }
  const reset = { [key]: NO_WORKSPACE_ROW_FILTERS[key] }
  if (view.kind === 'all') {
    applySidebarFilterPatch(useAppStore.getState(), reset)
    return
  }
  // live-only is the window behind the hide-sleeping filter, so resetting one resets the other
  const activityFilters =
    key === 'hideSleepingWorkspaces' && view.activityFilters.activityWindow === 'live-only'
      ? {
          ...view.activityFilters,
          activityWindow: DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS.activityWindow
        }
      : view.activityFilters
  windowStore().setDraft(view.viewId, {
    filters: { ...view.filters, ...reset },
    activityFilters,
    groupBy: view.groupBy,
    sortBy: view.sortBy
  })
}

/** Throws a saved view's unsaved edits away, or on All clears the filters, which is All's only edit. */
export function revertWindowView(
  view: Pick<
    WindowWorkspaceView,
    'kind' | 'viewId' | 'filters' | 'activityFilters' | 'groupBy' | 'sortBy'
  >
): void {
  if (view.kind === 'saved') {
    windowStore().setDraft(view.viewId, undefined)
    return
  }
  clearWindowViewFilters(view)
}

export function setWindowViewDraft(viewId: string, draft: WorkspaceViewDraft): void {
  windowStore().setDraft(viewId, draft)
}

export function applyAllViewFilterPatch(
  patch: Parameters<typeof applySidebarFilterPatch>[1]
): void {
  applySidebarFilterPatch(useAppStore.getState(), patch)
}

function newViewId(): string {
  return `view-${createBrowserUuid()}`
}

/**
 * Saves the window's current filter, group and sort as a new view and shows it. What the user had
 * on All moves into the view, so All goes back to unfiltered; a saved view's edits are consumed.
 */
export function saveWindowViewAsNew(
  view: Pick<
    WindowWorkspaceView,
    'kind' | 'viewId' | 'filters' | 'activityFilters' | 'groupBy' | 'sortBy'
  >,
  name: string,
  starred: boolean
): SavedWorkspaceView | null {
  const trimmed = name.trim().slice(0, SAVED_VIEW_NAME_MAX)
  if (!trimmed || view.kind === 'needs-you') {
    return null
  }
  const saved: SavedWorkspaceView = {
    id: newViewId(),
    name: trimmed,
    starred,
    filters: syncHideSleepingToActivityWindow(view.filters, view.activityFilters),
    activityFilters: view.activityFilters,
    groupBy: view.groupBy,
    sortBy: view.sortBy,
    createdAt: Date.now()
  }
  const store = useAppStore.getState()
  store.setSavedWorkspaceViews([...store.savedWorkspaceViews, saved])
  if (view.kind === 'all') {
    clearWindowViewFilters(view)
  } else {
    windowStore().setDraft(view.viewId, undefined)
  }
  windowStore().setActiveViewId(saved.id)
  return saved
}

/** Overwrites the showing saved view with the window's edits. */
export function saveWindowViewChanges(
  view: Pick<
    WindowWorkspaceView,
    'kind' | 'viewId' | 'filters' | 'activityFilters' | 'groupBy' | 'sortBy'
  >
): void {
  if (view.kind !== 'saved') {
    return
  }
  const store = useAppStore.getState()
  store.setSavedWorkspaceViews(
    store.savedWorkspaceViews.map((saved) =>
      saved.id === view.viewId
        ? {
            ...saved,
            filters: syncHideSleepingToActivityWindow(view.filters, view.activityFilters),
            activityFilters: view.activityFilters,
            groupBy: view.groupBy,
            sortBy: view.sortBy
          }
        : saved
    )
  )
  windowStore().setDraft(view.viewId, undefined)
}

function updateSavedView(
  id: string,
  change: (view: SavedWorkspaceView) => SavedWorkspaceView
): void {
  const store = useAppStore.getState()
  store.setSavedWorkspaceViews(
    store.savedWorkspaceViews.map((saved) => (saved.id === id ? change(saved) : saved))
  )
}

export function renameSavedView(id: string, name: string): void {
  const trimmed = name.trim().slice(0, SAVED_VIEW_NAME_MAX)
  if (trimmed) {
    updateSavedView(id, (saved) => ({ ...saved, name: trimmed }))
    rememberSectionName(id, trimmed)
  }
}

/** The name a section falls back to once its view is deleted. */
function rememberSectionName(viewId: string, name: string): void {
  const store = useAppStore.getState()
  if (store.workspaceViewSections.some((section) => section.viewId === viewId)) {
    store.setWorkspaceViewSections(
      store.workspaceViewSections.map((section) =>
        section.viewId === viewId ? { viewId, name } : section
      )
    )
  }
}

/** Lists a saved view's matches as a section on All, after the sections already there. */
export function showSavedViewAsSection(id: string): void {
  const store = useAppStore.getState()
  const saved = store.savedWorkspaceViews.find((view) => view.id === id)
  if (saved && !store.workspaceViewSections.some((section) => section.viewId === id)) {
    store.setWorkspaceViewSections([
      ...store.workspaceViewSections,
      { viewId: id, name: saved.name }
    ])
  }
}

/** Takes a section off All; its view and every workspace's group stay as they are. */
export function removeViewSection(viewId: string): void {
  const store = useAppStore.getState()
  store.setWorkspaceViewSections(
    store.workspaceViewSections.filter((section) => section.viewId !== viewId)
  )
}

export function setSavedViewStarred(id: string, starred: boolean): void {
  updateSavedView(id, (saved) => ({ ...saved, starred }))
}

/** Deletes a saved view; a window showing it returns to All, and its section stays, saying so. */
export function deleteSavedView(id: string): void {
  const store = useAppStore.getState()
  const deleted = store.savedWorkspaceViews.find((saved) => saved.id === id)
  if (deleted) {
    rememberSectionName(id, deleted.name)
  }
  store.setSavedWorkspaceViews(store.savedWorkspaceViews.filter((saved) => saved.id !== id))
  windowStore().setDraft(id, undefined)
  if (windowStore().activeViewId === id) {
    windowStore().setActiveViewId(ALL_WORKSPACE_VIEW_ID)
  }
}

/** Takes Needs you off the strip; the toggle badge keeps counting. */
export function setNeedsYouTabHidden(hidden: boolean): void {
  const store = useAppStore.getState()
  store.setHiddenBuiltinViews(hidden ? [BUILTIN_NEEDS_YOU_VIEW_ID] : [])
  if (hidden && windowStore().activeViewId === BUILTIN_NEEDS_YOU_VIEW_ID) {
    windowStore().setActiveViewId(ALL_WORKSPACE_VIEW_ID)
  }
}
