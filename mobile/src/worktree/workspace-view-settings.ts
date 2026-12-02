// Bi-directional mapping between the mobile workspaces screen's local view model
// and the desktop's shared PersistedUIState (read/written via the ui.get/ui.set
// RPCs). Keeping these settings in the same global store is what lets a grouping
// or filter change on the phone show up on desktop and vice-versa.

import type { WorkspaceStatusDefinition } from '../../../src/shared/worktree/types'
import {
  withDefaultWorkspaceStatuses,
  DEFAULT_WORKSPACE_STATUSES
} from '../../../src/shared/workspace-statuses'
import {
  NO_WORKSPACE_ROW_FILTERS,
  WORKSPACE_ROW_FILTER_KEYS,
  WORKSPACE_ROW_FILTER_UI_FIELDS
} from '../../../src/shared/workspace-view/workspace-row-filters'
import { resolveVisibleWorkspaceHostIds } from '../../../src/shared/workspace-view/workspace-host-visibility'
import type { PersistedUIState } from '../../../src/shared/persisted-ui-state-types'
import type { WORKSPACE_VIEW_UI_FIELDS } from '../../../src/shared/workspace-view/workspace-view-ui-fields'
import {
  ALL_WORKSPACE_VIEW_ID,
  BUILTIN_NEEDS_YOU_VIEW_ID,
  normalizeSavedWorkspaceViews,
  type SavedWorkspaceView
} from '../../../src/shared/workspace-view/workspace-view-ui'
import { resolveEffectiveWorkspaceView } from '../../../src/shared/workspace-view/effective-workspace-view'
import type { FilterState } from './workspace-list-types'
import type {
  AgentActivityDisplayMode,
  ProjectOrderBy,
  WorktreeCardProperty
} from '../../../src/shared/ui-chrome-types'
import { DEFAULT_WORKTREE_CARD_PROPERTIES } from '../../../src/shared/worktree/card-properties'
import {
  WORKSPACE_GROUP_BY_CHOICES,
  WORKSPACE_SORT_BY_CHOICES
} from '../../../src/shared/workspace-view/workspace-view-options'

// Desktop PersistedUIState fields this screen syncs (a structural subset).
export type WorkspaceViewSettings = {
  [Key in keyof FilterState as (typeof WORKSPACE_ROW_FILTER_UI_FIELDS)[Key]]?: Key extends
    | 'filterRepoIds'
    | 'tags'
    ? string[]
    : Key extends 'visibleHostIds'
      ? string[] | null
      : FilterState[Key]
} & Partial<
  Pick<
    PersistedUIState,
    | (typeof WORKSPACE_VIEW_UI_FIELDS)[number]
    // Written with the card properties only: whether they are a Card layout preset.
    | '_worktreeCardModeDefaulted'
  >
>

/** What `ui.get` adds for views; read-only here, because the phone never saves or edits a view. */
export type HostViewReads = WorkspaceViewSettings & {
  savedWorkspaceViews?: readonly unknown[]
  hiddenBuiltinViews?: readonly string[]
}

/** The list-shaping fields a view decides. */
export type MobileViewShape = Pick<MobileViewState, 'groupBy' | 'sortBy' | 'filters'>

export type MobileViewState = {
  groupBy: PersistedUIState['groupBy']
  sortBy: PersistedUIState['sortBy']
  filters: FilterState
  /** The desktop's saved views, as it last reported them. */
  savedViews: readonly SavedWorkspaceView[]
  hiddenBuiltinViews: readonly string[]
  /** This phone's own choice: All, Needs you or a saved view's id. Never written to the host. */
  activeViewId: string
  /** The desktop's own group, sort and filters while another view shows over them; null on All. */
  allViewShape: MobileViewShape | null
  collapsedGroups: readonly string[]
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  /** Null until the desktop's value is read; the served project list's order stands in. */
  projectOrderBy: ProjectOrderBy | null
  /** May hold a property a newer desktop added; it is carried back unchanged. */
  worktreeCardProperties: readonly WorktreeCardProperty[]
  agentActivityDisplayMode: AgentActivityDisplayMode
  /**
   * Whether the desktop shares "Hide other-client workspaces" with this phone. One that does not
   * (before #28986) marks a row other-client only while its own filter hides it. Null until the
   * first ui.get, so a new desktop's marks don't hide rows before its filter value arrives.
   */
  sharesOtherClientFilter: boolean | null
  /** Desktop settings, not UI state: read with settings.get; Card layout writes the first. */
  compactWorktreeCards: boolean
  newCardStyle: boolean
}

/** What the screen shows until the desktop's own values arrive. */
export const INITIAL_MOBILE_VIEW: MobileViewState = {
  groupBy: 'repo',
  sortBy: 'recent',
  filters: NO_WORKSPACE_ROW_FILTERS,
  savedViews: [],
  hiddenBuiltinViews: [],
  activeViewId: ALL_WORKSPACE_VIEW_ID,
  allViewShape: null,
  collapsedGroups: [],
  workspaceStatuses: DEFAULT_WORKSPACE_STATUSES,
  projectOrderBy: null,
  worktreeCardProperties: DEFAULT_WORKTREE_CARD_PROPERTIES,
  agentActivityDisplayMode: 'compact',
  sharesOtherClientFilter: null,
  compactWorktreeCards: false,
  newCardStyle: false
}

/**
 * An edit: the fields it sets, and for filters only the filters it touches. compactWorktreeCards
 * is a desktop setting, not ui.set state: only setCardLayout patches it, once the host accepted the setting.
 */
export type MobileViewPatch = Partial<
  Omit<
    MobileViewState,
    | 'filters'
    | 'sharesOtherClientFilter'
    | 'newCardStyle'
    | 'savedViews'
    | 'hiddenBuiltinViews'
    | 'activeViewId'
    | 'allViewShape'
  >
> & {
  filters?: Partial<FilterState>
}

const GROUP_BY_VALUES: readonly string[] = WORKSPACE_GROUP_BY_CHOICES.map((choice) => choice.id)
const SORT_BY_VALUES: readonly string[] = WORKSPACE_SORT_BY_CHOICES.map((choice) => choice.id)

function isGroupBy(value: string | undefined): value is PersistedUIState['groupBy'] {
  return value !== undefined && GROUP_BY_VALUES.includes(value)
}

function isSortBy(value: string | undefined): value is PersistedUIState['sortBy'] {
  return value !== undefined && SORT_BY_VALUES.includes(value)
}

/** The filters the list applies: an older desktop's other-client marks are already its verdict. */
export function rowFiltersForView(view: MobileViewState): FilterState {
  return view.sharesOtherClientFilter === false
    ? { ...view.filters, hideWorkspacesFromOtherDevices: true }
    : view.filters
}

/**
 * Map a user edit to the ui.set payload, carrying only the fields the edit touched.
 *
 * Why patch-only (STA-5781): the shared store is edited concurrently by desktop and web clients.
 * Echoing the whole snapshot let a stale mirror revert sibling fields another client had just
 * changed; the host merges partial updates field-by-field.
 */
export function buildWorkspaceViewSettingsUpdate(
  patch: MobileViewPatch,
  next: MobileViewState,
  options: { cardLayoutPreset?: boolean } = {}
): WorkspaceViewSettings {
  const update: WorkspaceViewSettings = {}
  if ('groupBy' in patch) {
    update.groupBy = next.groupBy
  }
  if ('sortBy' in patch) {
    update.sortBy = next.sortBy
  }
  for (const key of WORKSPACE_ROW_FILTER_KEYS) {
    // Why not tags: the phone's tag filter stays on the phone and is never written to the host.
    if (key !== 'tags' && patch.filters && key in patch.filters) {
      const value = next.filters[key]
      Object.assign(update, {
        [WORKSPACE_ROW_FILTER_UI_FIELDS[key]]: Array.isArray(value) ? [...value] : value
      })
    }
  }
  const hostIds = next.filters.visibleHostIds
  // An older desktop reads its legacy scope when the list is null, so "all" must be written too.
  if (patch.filters && 'visibleHostIds' in patch.filters && (hostIds?.length ?? 1) === 1) {
    update.workspaceHostScope = hostIds?.[0] ?? 'all'
  }
  if ('projectOrderBy' in patch && next.projectOrderBy) {
    update.projectOrderBy = next.projectOrderBy
  }
  if ('worktreeCardProperties' in patch) {
    update.worktreeCardProperties = [...next.worktreeCardProperties]
    // As the desktop's own edit: a hand-picked set is no longer a Card layout preset.
    update._worktreeCardModeDefaulted = options.cardLayoutPreset === true
  }
  if ('agentActivityDisplayMode' in patch) {
    update.agentActivityDisplayMode = next.agentActivityDisplayMode
  }
  if ('collapsedGroups' in patch) {
    update.collapsedGroups = [...next.collapsedGroups]
  }
  if ('workspaceStatuses' in patch) {
    update.workspaceStatuses = [...next.workspaceStatuses]
  }
  return update
}

function isViewAvailable(
  viewId: string,
  savedViews: readonly SavedWorkspaceView[],
  hiddenBuiltinViews: readonly string[]
): boolean {
  if (viewId === BUILTIN_NEEDS_YOU_VIEW_ID) {
    return !hiddenBuiltinViews.includes(BUILTIN_NEEDS_YOU_VIEW_ID)
  }
  return savedViews.some((view) => view.id === viewId)
}

/** The list shape a view gives, resolved as the desktop resolves it; the desktop's own shape is kept behind it. */
function shapeForView(
  viewId: string,
  desktop: MobileViewShape,
  savedViews: readonly SavedWorkspaceView[]
): MobileViewShape & Pick<MobileViewState, 'allViewShape'> {
  const effective = resolveEffectiveWorkspaceView(
    viewId,
    { ...desktop, filters: { ...desktop.filters, tags: desktop.filters.tags ?? [] }, savedViews },
    {}
  )
  const shown = {
    groupBy: effective.groupBy,
    sortBy: effective.sortBy,
    filters: effective.filters
  }
  return viewId === ALL_WORKSPACE_VIEW_ID || effective.viewId === ALL_WORKSPACE_VIEW_ID
    ? { ...desktop, allViewShape: null }
    : { ...shown, allViewShape: desktop }
}

/** Switches this phone to a view; the choice stays on the phone and the host is never told. */
export function switchMobileView(current: MobileViewState, viewId: string): MobileViewState {
  const desktop: MobileViewShape = current.allViewShape ?? current
  const shape = shapeForView(viewId, desktop, current.savedViews)
  return {
    ...current,
    ...shape,
    activeViewId: shape.allViewShape ? viewId : ALL_WORKSPACE_VIEW_ID
  }
}

// Apply a desktop PersistedUIState onto the local view state, leaving any field
// the desktop hasn't set untouched (so a partial ui.get doesn't clobber).
export function applyDesktopViewSettings(
  current: MobileViewState,
  settings: HostViewReads
): MobileViewState {
  // Why: a partially hydrated desktop settings payload may carry an empty
  // status catalog; mobile must keep renderable groups instead of hiding rows.
  const workspaceStatuses = settings.workspaceStatuses
    ? withDefaultWorkspaceStatuses(settings.workspaceStatuses)
    : current.workspaceStatuses
  // While another view shows, the desktop's values land behind it, never over it.
  const allShape: MobileViewShape = current.allViewShape ?? current
  const filters: FilterState = { ...allShape.filters }
  for (const key of WORKSPACE_ROW_FILTER_KEYS) {
    const value = settings[WORKSPACE_ROW_FILTER_UI_FIELDS[key]]
    if (key !== 'visibleHostIds' && key !== 'tags' && value !== undefined) {
      Object.assign(filters, { [key]: value })
    }
  }
  // As the desktop reads it: with no list saved, its legacy single-host scope still narrows.
  if (settings.visibleWorkspaceHostIds !== undefined || settings.workspaceHostScope !== undefined) {
    filters.visibleHostIds = resolveVisibleWorkspaceHostIds(
      settings.visibleWorkspaceHostIds,
      settings.workspaceHostScope
    )
  }
  const savedViews =
    settings.savedWorkspaceViews === undefined
      ? current.savedViews
      : normalizeSavedWorkspaceViews(settings.savedWorkspaceViews)
  const hiddenBuiltinViews = settings.hiddenBuiltinViews ?? current.hiddenBuiltinViews
  const desktopShape: MobileViewShape = {
    groupBy: isGroupBy(settings.groupBy) ? settings.groupBy : allShape.groupBy,
    sortBy: isSortBy(settings.sortBy) ? settings.sortBy : allShape.sortBy,
    filters
  }
  const activeViewId = isViewAvailable(current.activeViewId, savedViews, hiddenBuiltinViews)
    ? current.activeViewId
    : ALL_WORKSPACE_VIEW_ID
  // A view the phone already shows keeps its own edits; only the desktop's shape behind it moves.
  const shape: Pick<MobileViewState, keyof MobileViewShape | 'allViewShape'> =
    activeViewId === ALL_WORKSPACE_VIEW_ID
      ? { ...desktopShape, allViewShape: null }
      : activeViewId === current.activeViewId && current.allViewShape
        ? {
            groupBy: current.groupBy,
            sortBy: current.sortBy,
            filters: current.filters,
            allViewShape: desktopShape
          }
        : shapeForView(activeViewId, desktopShape, savedViews)
  return {
    ...shape,
    savedViews,
    hiddenBuiltinViews,
    activeViewId,
    collapsedGroups: settings.collapsedGroups ?? current.collapsedGroups,
    workspaceStatuses,
    projectOrderBy: settings.projectOrderBy ?? current.projectOrderBy,
    worktreeCardProperties: settings.worktreeCardProperties ?? current.worktreeCardProperties,
    agentActivityDisplayMode: settings.agentActivityDisplayMode ?? current.agentActivityDisplayMode,
    // Each ui.get is the desktop's whole state, so the field's absence means it keeps the filter.
    sharesOtherClientFilter: settings.hideWorkspacesFromOtherDevices !== undefined,
    compactWorktreeCards: current.compactWorktreeCards,
    newCardStyle: current.newCardStyle
  }
}
