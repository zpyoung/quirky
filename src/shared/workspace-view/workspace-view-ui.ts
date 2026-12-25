import { z } from 'zod'
import { parseExecutionHostId, type ExecutionHostId } from '../execution-host'
import type { PersistedUIState } from '../persisted-ui-state-types'
import {
  normalizeWorkspaceViewActivityFilters,
  omitSavedViewActivityFilters,
  syncHideSleepingToActivityWindow,
  WorkspaceViewActivityFiltersParam,
  type WorkspaceViewActivityFilters
} from '../fork-workspace-view-filters/workspace-view-activity-filters'
import {
  WORKTREE_TAG_COLORS,
  normalizeTagName,
  type WorktreeTagColor
} from '../worktree-tags/worktree-tag-types'
import {
  NO_WORKSPACE_ROW_FILTERS,
  type WorkspaceRowFilters,
  type WorkspaceViewFilters
} from './workspace-row-filters'

export type WorkspaceViewGroupBy = PersistedUIState['groupBy']
export type WorkspaceViewSortBy = PersistedUIState['sortBy']

export const WORKSPACE_VIEW_GROUP_BY_VALUES = [
  'none',
  'workspace-status',
  'repo',
  'pr-status',
  'tag'
] as const satisfies readonly WorkspaceViewGroupBy[]

export const WORKSPACE_VIEW_SORT_BY_VALUES = [
  'name',
  'smart',
  'recent',
  'repo',
  'manual'
] as const satisfies readonly WorkspaceViewSortBy[]

// A value added to the persisted unions fails to compile until the lists above carry it.
const _groupByCovered: Exclude<
  WorkspaceViewGroupBy,
  (typeof WORKSPACE_VIEW_GROUP_BY_VALUES)[number]
> extends never
  ? true
  : never = true
const _sortByCovered: Exclude<
  WorkspaceViewSortBy,
  (typeof WORKSPACE_VIEW_SORT_BY_VALUES)[number]
> extends never
  ? true
  : never = true
void _groupByCovered
void _sortByCovered

export const SAVED_VIEW_NAME_MAX = 60
export const BUILTIN_NEEDS_YOU_VIEW_ID = 'needs-you'
export const ALL_WORKSPACE_VIEW_ID = 'all'
export const PENDING_TAG_OP_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

export type SavedWorkspaceView = {
  id: string
  name: string
  starred: boolean
  filters: WorkspaceViewFilters
  /** Optional so older fixtures and the phone compile; normalizeSavedWorkspaceViews always fills it. */
  activityFilters?: WorkspaceViewActivityFilters
  groupBy: WorkspaceViewGroupBy
  sortBy: WorkspaceViewSortBy
  createdAt: number
}

/** A saved view that also lists its matches as a section on All. Array order is display order. */
export type WorkspaceViewSection = {
  viewId: string
  /** The view's last known name, shown only once the view itself is gone. */
  name: string
}

export type HiddenBuiltinView = typeof BUILTIN_NEEDS_YOU_VIEW_ID

export type PendingTagCatalogOp = {
  op: 'rename' | 'recolor' | 'delete'
  /** The tag's name as the hosts that still hold it spell it. */
  name: string
  newName?: string
  color?: WorktreeTagColor | null
  at: number
  /** Hosts that already took this op; each host takes it at most once. */
  appliedHostIds?: string[]
}

const FilterToggle = z.boolean().optional()
const HostIdParam = z.custom<ExecutionHostId>(
  (value): value is ExecutionHostId =>
    typeof value === 'string' && parseExecutionHostId(value) !== null
)

/** The keys of a saved view's filters; a filter added to WorkspaceRowFilters fails to compile here. */
const SavedViewFilterFields = {
  hideSleepingWorkspaces: z.boolean(),
  alwaysShowDefaultBranchWorkspace: FilterToggle,
  hideDefaultBranchWorkspace: z.boolean(),
  hideAutomationGeneratedWorkspaces: z.boolean(),
  hideCliCreatedWorkspaces: z.boolean(),
  hideDetachedHeadWorkspaces: z.boolean(),
  hideWorkspacesFromOtherDevices: z.boolean(),
  filterRepoIds: z.array(z.string()).readonly(),
  visibleHostIds: z.array(HostIdParam).readonly().nullable(),
  tags: z.array(z.string()).readonly()
} satisfies { [Key in keyof WorkspaceRowFilters]-?: z.ZodType }

export const SavedWorkspaceViewParam = z
  .object({
    id: z.string().min(1),
    name: z.string().max(SAVED_VIEW_NAME_MAX),
    starred: z.boolean(),
    filters: z.object(SavedViewFilterFields).strict(),
    activityFilters: WorkspaceViewActivityFiltersParam.optional(),
    groupBy: z.enum(WORKSPACE_VIEW_GROUP_BY_VALUES),
    sortBy: z.enum(WORKSPACE_VIEW_SORT_BY_VALUES),
    createdAt: z.number().finite()
  })
  .strict()

const WorkspaceViewSectionParam = z
  .object({
    viewId: z.string().min(1),
    name: z.string().max(SAVED_VIEW_NAME_MAX)
  })
  .strict()

const PendingTagCatalogOpParam = z
  .object({
    op: z.enum(['rename', 'recolor', 'delete']),
    name: z.string(),
    newName: z.string().optional(),
    color: z.enum(WORKTREE_TAG_COLORS).nullable().optional(),
    at: z.number().finite(),
    appliedHostIds: z.array(z.string()).optional()
  })
  .strict()

/** The new keys on the strict `ui.set` schema; kept apart so the shared params file only spreads it. */
export const WorkspaceViewUIUpdateFields = {
  savedWorkspaceViews: z.array(SavedWorkspaceViewParam).optional(),
  workspaceTagFilter: z.array(z.string()).optional(),
  hiddenBuiltinViews: z.array(z.literal(BUILTIN_NEEDS_YOU_VIEW_ID)).optional(),
  workspaceViewSections: z.array(WorkspaceViewSectionParam).optional(),
  pendingTagCatalogOps: z.array(PendingTagCatalogOpParam).optional()
}

/** UI fields an older host's strict `ui.set` rejects as a whole. */
export const TAG_CAPABILITY_UI_KEYS = [
  'savedWorkspaceViews',
  'workspaceTagFilter',
  'hiddenBuiltinViews'
] as const

/**
 * The `ui.set` payload a host that never advertised worktree-tags.v1 can accept: its strict schema
 * rejects the new keys, a `tag` grouping and a `tags` card property, and one unknown value fails
 * the whole call. A host that lacks only the activity-filters capability still takes saved views,
 * minus that group. A host without ui.notifications-mute.v1 rejects the per-workspace mute map, and
 * one without workspace-view-sections.v1 rejects the section list.
 */
export function omitUiFieldsUnsupportedByOlderHost<T extends object>(
  update: T,
  hostSupportsTags: boolean,
  hostSupportsViewActivityFilters = true,
  hostSupportsNotificationsMute = true,
  hostSupportsViewSections = true
): Partial<T> {
  const compatible = omitTagAndViewFields(update, hostSupportsTags, hostSupportsViewActivityFilters)
  const unsupported = [
    ...(hostSupportsNotificationsMute ? [] : ['notificationsMutedByWorktree']),
    ...(hostSupportsViewSections ? [] : ['workspaceViewSections'])
  ]
  if (!unsupported.some((key) => key in compatible)) {
    return compatible
  }
  const kept: Partial<T> = {}
  for (const [key, value] of Object.entries(compatible)) {
    if (!unsupported.includes(key)) {
      Object.assign(kept, { [key]: value })
    }
  }
  return kept
}

function omitTagAndViewFields<T extends object>(
  update: T,
  hostSupportsTags: boolean,
  hostSupportsViewActivityFilters: boolean
): Partial<T> {
  if (hostSupportsTags) {
    return hostSupportsViewActivityFilters ? update : omitViewActivityFilters(update)
  }
  const kept: Partial<T> = {}
  for (const [key, value] of Object.entries(update)) {
    const dropped =
      TAG_CAPABILITY_UI_KEYS.some((tagKey) => tagKey === key) ||
      (key === 'groupBy' && value === 'tag')
    if (dropped) {
      continue
    }
    const cardProperties =
      key === 'worktreeCardProperties' && Array.isArray(value)
        ? value.filter((property) => property !== 'tags')
        : value
    Object.assign(kept, { [key]: cardProperties })
  }
  return kept
}

function omitViewActivityFilters<T extends object>(update: T): Partial<T> {
  const views = Object.entries(update).find(([key]) => key === 'savedWorkspaceViews')?.[1]
  if (!Array.isArray(views)) {
    return update
  }
  return { ...update, savedWorkspaceViews: omitSavedViewActivityFilters(views) }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

/** Distinct normalized tag names, in first-seen order. */
export function normalizeWorkspaceTagFilter(value: unknown): string[] {
  const seen = new Set<string>()
  for (const name of stringArray(value)) {
    const normalized = normalizeTagName(name)
    if (normalized) {
      seen.add(normalized)
    }
  }
  return [...seen]
}

export function normalizeHiddenBuiltinViews(value: unknown): HiddenBuiltinView[] {
  return Array.isArray(value) && value.includes(BUILTIN_NEEDS_YOU_VIEW_ID)
    ? [BUILTIN_NEEDS_YOU_VIEW_ID]
    : []
}

/** Valid sections only, one per view, in display order; a view's own existence is not checked. */
export function normalizeWorkspaceViewSections(value: unknown): WorkspaceViewSection[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  const sections: WorkspaceViewSection[] = []
  for (const entry of value) {
    const parsed = WorkspaceViewSectionParam.safeParse(entry)
    if (parsed.success && !seen.has(parsed.data.viewId)) {
      seen.add(parsed.data.viewId)
      sections.push(parsed.data)
    }
  }
  return sections
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/** A stored view's filters with every missing or malformed field at its default. */
export function normalizeSavedViewFilters(value: unknown): WorkspaceViewFilters {
  const raw = isRecord(value) ? value : {}
  const defaults = NO_WORKSPACE_ROW_FILTERS
  return {
    hideSleepingWorkspaces: readBoolean(raw.hideSleepingWorkspaces, false),
    alwaysShowDefaultBranchWorkspace: readBoolean(
      raw.alwaysShowDefaultBranchWorkspace,
      defaults.alwaysShowDefaultBranchWorkspace !== false
    ),
    hideDefaultBranchWorkspace: readBoolean(raw.hideDefaultBranchWorkspace, false),
    hideAutomationGeneratedWorkspaces: readBoolean(raw.hideAutomationGeneratedWorkspaces, false),
    hideCliCreatedWorkspaces: readBoolean(raw.hideCliCreatedWorkspaces, false),
    hideDetachedHeadWorkspaces: readBoolean(raw.hideDetachedHeadWorkspaces, false),
    hideWorkspacesFromOtherDevices: readBoolean(raw.hideWorkspacesFromOtherDevices, false),
    filterRepoIds: stringArray(raw.filterRepoIds),
    visibleHostIds: Array.isArray(raw.visibleHostIds)
      ? stringArray(raw.visibleHostIds).flatMap((id) => parseExecutionHostId(id)?.id ?? [])
      : null,
    tags: normalizeWorkspaceTagFilter(raw.tags)
  }
}

function oneOf<T extends string>(values: readonly T[], value: unknown, fallback: T): T {
  return values.find((candidate) => candidate === value) ?? fallback
}

/** Valid views only, ids unique, names trimmed to the cap; a view with no id or name is dropped. */
export function normalizeSavedWorkspaceViews(value: unknown): SavedWorkspaceView[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  const views: SavedWorkspaceView[] = []
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string') {
      continue
    }
    const name = entry.name.trim().slice(0, SAVED_VIEW_NAME_MAX)
    if (!entry.id || !name || seen.has(entry.id) || entry.id === ALL_WORKSPACE_VIEW_ID) {
      continue
    }
    seen.add(entry.id)
    const rowFilters = normalizeSavedViewFilters(entry.filters)
    const activityFilters = normalizeWorkspaceViewActivityFilters(
      entry.activityFilters,
      rowFilters.hideSleepingWorkspaces
    )
    views.push({
      id: entry.id,
      name,
      starred: entry.starred === true,
      filters: syncHideSleepingToActivityWindow(rowFilters, activityFilters),
      activityFilters,
      groupBy: oneOf(WORKSPACE_VIEW_GROUP_BY_VALUES, entry.groupBy, 'repo'),
      sortBy: oneOf(WORKSPACE_VIEW_SORT_BY_VALUES, entry.sortBy, 'recent'),
      createdAt:
        typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
          ? entry.createdAt
          : 0
    })
  }
  return views
}

/** Valid ops younger than 30 days; an older op is dropped so a long-offline host never replays it. */
export function normalizePendingTagCatalogOps(
  value: unknown,
  now: number = Date.now()
): PendingTagCatalogOp[] {
  if (!Array.isArray(value)) {
    return []
  }
  const ops: PendingTagCatalogOp[] = []
  for (const entry of value) {
    const parsed = PendingTagCatalogOpParam.safeParse(entry)
    if (parsed.success && now - parsed.data.at <= PENDING_TAG_OP_MAX_AGE_MS) {
      ops.push(parsed.data)
    }
  }
  return ops
}
