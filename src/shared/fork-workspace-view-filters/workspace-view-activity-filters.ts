import { z } from 'zod'
import {
  DEFAULT_WORKSPACE_ACTIVITY_CUSTOM_DAYS,
  isValidWorkspaceActivityCustomDays,
  isWorkspaceActivityWindow,
  type WorkspaceActivityWindow
} from '../fork-workspace-activity-window/workspace-activity-window'

/** The activity window, review flags and archived toggle a saved view remembers beside its row filters. */
export type WorkspaceViewActivityFilters = {
  activityWindow: WorkspaceActivityWindow
  activityCustomDays: number
  hideCompletedReviewWorkspaces: boolean
  hidePassingCheckWorkspaces: boolean
  hideArchivedWorkspaces: boolean
}

export const DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS: WorkspaceViewActivityFilters = {
  activityWindow: 'all',
  activityCustomDays: DEFAULT_WORKSPACE_ACTIVITY_CUSTOM_DAYS,
  hideCompletedReviewWorkspaces: false,
  hidePassingCheckWorkspaces: false,
  hideArchivedWorkspaces: true
}

export const WorkspaceViewActivityFiltersParam = z
  .object({
    activityWindow: z.custom<WorkspaceActivityWindow>(isWorkspaceActivityWindow),
    activityCustomDays: z.custom<number>(isValidWorkspaceActivityCustomDays),
    hideCompletedReviewWorkspaces: z.boolean(),
    hidePassingCheckWorkspaces: z.boolean(),
    hideArchivedWorkspaces: z.boolean()
  })
  .strict()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * A stored view's activity group with every missing or malformed field at its default. A view
 * saved before the group existed (missing or not an object) derives its window from the
 * hide-sleeping row filter; inside an existing group a malformed window is just the default.
 */
export function normalizeWorkspaceViewActivityFilters(
  value: unknown,
  legacyHideSleeping: boolean
): WorkspaceViewActivityFilters {
  const defaults = DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS
  if (!isRecord(value)) {
    return {
      ...defaults,
      activityWindow: legacyHideSleeping ? 'live-only' : defaults.activityWindow
    }
  }
  const raw = value
  return {
    activityWindow: isWorkspaceActivityWindow(raw.activityWindow)
      ? raw.activityWindow
      : defaults.activityWindow,
    activityCustomDays: isValidWorkspaceActivityCustomDays(raw.activityCustomDays)
      ? raw.activityCustomDays
      : defaults.activityCustomDays,
    hideCompletedReviewWorkspaces: readBoolean(
      raw.hideCompletedReviewWorkspaces,
      defaults.hideCompletedReviewWorkspaces
    ),
    hidePassingCheckWorkspaces: readBoolean(
      raw.hidePassingCheckWorkspaces,
      defaults.hidePassingCheckWorkspaces
    ),
    hideArchivedWorkspaces: readBoolean(raw.hideArchivedWorkspaces, defaults.hideArchivedWorkspaces)
  }
}

/** The activity window owns Live only, so the row filter that mirrors it follows the window. */
export function syncHideSleepingToActivityWindow<F extends { hideSleepingWorkspaces: boolean }>(
  filters: F,
  activity: WorkspaceViewActivityFilters
): F {
  const hideSleepingWorkspaces = activity.activityWindow === 'live-only'
  return filters.hideSleepingWorkspaces === hideSleepingWorkspaces
    ? filters
    : { ...filters, hideSleepingWorkspaces }
}

/** The reverse, for a client that edits only the hide-sleeping filter: the window follows it. */
export function syncActivityWindowToHideSleeping(
  activity: WorkspaceViewActivityFilters,
  hideSleeping: boolean
): WorkspaceViewActivityFilters {
  if ((activity.activityWindow === 'live-only') === hideSleeping) {
    return activity
  }
  return {
    ...activity,
    activityWindow: hideSleeping
      ? 'live-only'
      : DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS.activityWindow
  }
}

/** Custom days only matter while both sides are on the custom window. */
export function workspaceViewActivityFiltersDiffer(
  a: WorkspaceViewActivityFilters,
  b: WorkspaceViewActivityFilters
): boolean {
  return (
    a.activityWindow !== b.activityWindow ||
    (a.activityWindow === 'custom' &&
      b.activityWindow === 'custom' &&
      a.activityCustomDays !== b.activityCustomDays) ||
    a.hideCompletedReviewWorkspaces !== b.hideCompletedReviewWorkspaces ||
    a.hidePassingCheckWorkspaces !== b.hidePassingCheckWorkspaces ||
    a.hideArchivedWorkspaces !== b.hideArchivedWorkspaces
  )
}

/** Live only is left out because the hide-sleeping row filter already counts it. */
export function isWorkspaceViewActivityFiltersActive(a: WorkspaceViewActivityFilters): boolean {
  return workspaceViewActivityFiltersDiffer(
    a.activityWindow === 'live-only' ? { ...a, activityWindow: 'all' } : a,
    DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS
  )
}

/** The Filter badge's addend; showing archived never counts. */
export function countActiveWorkspaceViewActivityFilters(a: WorkspaceViewActivityFilters): number {
  return (
    (a.activityWindow !== 'all' && a.activityWindow !== 'live-only' ? 1 : 0) +
    (a.hideCompletedReviewWorkspaces ? 1 : 0) +
    (a.hidePassingCheckWorkspaces ? 1 : 0)
  )
}

/**
 * Raw `ui.set` views with the stored group copied onto any view whose incoming copy omits the
 * key, which is what a client older than the group sends.
 */
export function preserveSavedViewActivityFilters(incoming: unknown, stored: unknown): unknown {
  if (!Array.isArray(incoming)) {
    return incoming
  }
  const storedById = new Map<unknown, unknown>()
  if (Array.isArray(stored)) {
    for (const view of stored) {
      if (isRecord(view) && Object.hasOwn(view, 'activityFilters')) {
        storedById.set(view.id, view.activityFilters)
      }
    }
  }
  return incoming.map((view) =>
    isRecord(view) && !Object.hasOwn(view, 'activityFilters') && storedById.has(view.id)
      ? { ...view, activityFilters: storedById.get(view.id) }
      : view
  )
}

/** Raw views without the group, for a host that rejects the key. */
export function omitSavedViewActivityFilters(views: readonly unknown[]): unknown[] {
  return views.map((view) => {
    if (!isRecord(view)) {
      return view
    }
    const { activityFilters: _omitted, ...rest } = view
    return rest
  })
}
