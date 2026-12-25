import { savedViewActivityFilters } from '../../../src/shared/workspace-view/effective-workspace-view'
import { syncActivityWindowToHideSleeping } from '../../../src/shared/fork-workspace-view-filters/workspace-view-activity-filters'
import {
  ALL_WORKSPACE_VIEW_ID,
  BUILTIN_NEEDS_YOU_VIEW_ID,
  SAVED_VIEW_NAME_MAX,
  normalizeSavedViewFilters,
  normalizeSavedWorkspaceViews,
  type SavedWorkspaceView
} from '../../../src/shared/workspace-view/workspace-view-ui'
import {
  activeSavedView,
  rebaseViewEdits,
  switchMobileView,
  type MobileViewLayout,
  type MobileViewState
} from './workspace-view-settings'

export type ViewSaveRequest =
  /** `id` is made once per name form, so a save whose reply was lost is repeated, not doubled. */
  | { kind: 'new'; id: string; name: string; starred: boolean; createdAt: number }
  | { kind: 'changes' }

/**
 * The host's whole view list with this phone's save in it, or null when there is nothing to save
 * to: the Attention view takes none, and the view being changed may be gone. Fields a newer host
 * keeps on a view go back as it sent them.
 */
export function savedViewsAfterSave(
  hostViews: readonly unknown[],
  view: MobileViewState,
  request: ViewSaveRequest
): unknown[] | null {
  const saved = savedViewFor(hostViews, view, request)
  if (!saved) {
    return null
  }
  let found = false
  const views = hostViews.map((entry) => {
    if (!isRecord(entry) || entry.id !== saved.id) {
      return entry
    }
    found = true
    const filters = isRecord(entry.filters) ? entry.filters : {}
    return { ...entry, ...saved, filters: { ...filters, ...saved.filters } }
  })
  return found ? views : [...views, saved]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function savedViewFor(
  hostViews: readonly unknown[],
  view: MobileViewState,
  request: ViewSaveRequest
): SavedWorkspaceView | null {
  const shownFrom = activeSavedView(view)
  if (request.kind === 'new') {
    const name = request.name.trim().slice(0, SAVED_VIEW_NAME_MAX)
    if (!name || view.activeViewId === BUILTIN_NEEDS_YOU_VIEW_ID) {
      return null
    }
    const filters = normalizeSavedViewFilters(view.filters)
    return {
      id: request.id,
      name,
      starred: request.starred,
      filters,
      // The phone shows no activity filters, so a copy keeps its original's; on All the host's defaults apply.
      ...(shownFrom && {
        activityFilters: syncActivityWindowToHideSleeping(
          savedViewActivityFilters(shownFrom),
          filters.hideSleepingWorkspaces
        )
      }),
      groupBy: view.groupBy,
      sortBy: view.sortBy,
      createdAt: request.createdAt
    }
  }
  const onHost = normalizeSavedWorkspaceViews(hostViews).find((entry) => entry.id === shownFrom?.id)
  if (!shownFrom || !onHost) {
    return null
  }
  const layout = rebaseViewEdits(view, shownFrom, onHost)
  return {
    ...onHost,
    ...layout,
    activityFilters: syncActivityWindowToHideSleeping(
      savedViewActivityFilters(onHost),
      layout.filters.hideSleepingWorkspaces
    )
  }
}

function layoutOf({ groupBy, sortBy, filters }: MobileViewLayout): MobileViewLayout {
  return { groupBy, sortBy, filters }
}

/** The phone after its save landed: it shows a new view, and no other device's choice moves. */
export function viewAfterSave(
  current: MobileViewState,
  /** The phone as it was when the save was built. */
  sent: MobileViewState,
  hostViews: readonly unknown[],
  request: ViewSaveRequest
): MobileViewState {
  const saved = { ...current, savedViews: normalizeSavedWorkspaceViews(hostViews) }
  if (request.kind === 'changes') {
    const base = activeSavedView(sent)
    const now = activeSavedView(saved)
    if (!base || !now || base.id !== now.id) {
      return saved
    }
    // An edit made while the save was out stays unsaved over what landed.
    const sentView = {
      ...base,
      ...layoutOf(sent),
      filters: normalizeSavedViewFilters(sent.filters)
    }
    return { ...saved, ...rebaseViewEdits(current, sentView, now) }
  }
  const all = saved.allViewLayout ?? saved
  // The phone's own tag filter moved into the view, so All goes back to every tag.
  const layout =
    current.activeViewId === ALL_WORKSPACE_VIEW_ID
      ? { ...all, filters: { ...all.filters, tags: [] } }
      : all
  return switchMobileView(
    {
      ...saved,
      allViewLayout: layoutOf(layout)
    },
    request.id
  )
}
