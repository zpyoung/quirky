import type { ExecutionHostId } from '../execution-host'
import type { PersistedUIState } from '../persisted-ui-state-types'
import { normalizeTagName } from '../worktree-tags/worktree-tag-types'
import {
  isHiddenByKindSwitch,
  type WorkspaceKind,
  type WorkspaceKindSwitches
} from '../worktree/workspace-kinds'

/** The Workspace options filters, under their persisted names. One value, shared by every surface. */
export type WorkspaceRowFilters = WorkspaceKindSwitches & {
  hideSleepingWorkspaces: boolean
  /** Keeps each project's main workspace out of the "Hide sleeping" sweep. Absent means on (#8873). */
  alwaysShowDefaultBranchWorkspace?: boolean
  hideWorkspacesFromOtherDevices: boolean
  filterRepoIds: readonly string[]
  /** The hosts shown; null shows every host. */
  visibleHostIds: readonly ExecutionHostId[] | null
  /** Normalized tag names; a row passes when it carries any of them. Absent or empty shows every row. */
  tags?: readonly string[]
}

/** The filters a view saves and the sidebar shows: every filter set, tags included. */
export type WorkspaceViewFilters = WorkspaceRowFilters & { tags: readonly string[] }

/** Each filter's PersistedUIState field; a filter added to WorkspaceRowFilters fails to compile until listed. */
export const WORKSPACE_ROW_FILTER_UI_FIELDS = {
  hideSleepingWorkspaces: 'hideSleepingWorkspaces',
  alwaysShowDefaultBranchWorkspace: 'alwaysShowDefaultBranchWorkspace',
  hideDefaultBranchWorkspace: 'hideDefaultBranchWorkspace',
  hideAutomationGeneratedWorkspaces: 'hideAutomationGeneratedWorkspaces',
  hideCliCreatedWorkspaces: 'hideCliCreatedWorkspaces',
  hideDetachedHeadWorkspaces: 'hideDetachedHeadWorkspaces',
  hideWorkspacesFromOtherDevices: 'hideWorkspacesFromOtherDevices',
  filterRepoIds: 'filterRepoIds',
  visibleHostIds: 'visibleWorkspaceHostIds',
  tags: 'workspaceTagFilter'
} as const satisfies { [Key in keyof WorkspaceRowFilters]: keyof PersistedUIState }

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the keys of a literal that satisfies a mapped type over WorkspaceRowFilters.
export const WORKSPACE_ROW_FILTER_KEYS = Object.keys(
  WORKSPACE_ROW_FILTER_UI_FIELDS
) as readonly (keyof WorkspaceRowFilters)[]

/** Every filter off, the default-branch exemption on, every project and host shown. */
export const NO_WORKSPACE_ROW_FILTERS: WorkspaceViewFilters = {
  hideSleepingWorkspaces: false,
  alwaysShowDefaultBranchWorkspace: true,
  hideDefaultBranchWorkspace: false,
  hideAutomationGeneratedWorkspaces: false,
  hideCliCreatedWorkspaces: false,
  hideDetachedHeadWorkspaces: false,
  hideWorkspacesFromOtherDevices: false,
  filterRepoIds: [],
  visibleHostIds: null,
  tags: []
}

/**
 * How one surface reads the facts the filters decide on from its own rows. The desktop derives
 * them from its worktrees and tabs; the phone reads what the host stamped on the rows it served,
 * so a fact an older host never sent reads false and the row stays visible.
 */
export type WorkspaceRowFactReader<Row> = {
  isArchived: (row: Row) => boolean
  isInHiddenProject?: (row: Row) => boolean
  /** A folder workspace follows only the host and other-client filters (useSidebarHostVisibleScope). */
  isFolderWorkspace: (row: Row) => boolean
  repoId: (row: Row) => string
  /** Null when the row's host cannot be resolved; a host filter then hides it. */
  hostId: (row: Row) => ExecutionHostId | null
  isOtherClient: (row: Row) => boolean
  isDefaultBranch: (row: Row) => boolean
  isAutomationCreated: (row: Row) => boolean
  isCliCreated: (row: Row) => boolean
  isDetachedHead: (row: Row) => boolean
  isMainWorktree: (row: Row) => boolean
  isSleeping: (row: Row) => boolean
  /**
   * The row's tag names, its own and inherited (inherited-tags.ts). Undefined means the row's host predates tags, which a tag filter excludes
   * and never reads as "no tags". A reader that omits this treats every row as such a host's.
   */
  tags?: (row: Row) => readonly string[] | undefined
}

/**
 * Whether "Hide sleeping" must keep this row (#8873).
 *
 * Why the main worktree and not the default-branch test: the project's primary checkout is its only
 * guaranteed entry point. Detached-HEAD and offline SSH mains fail the default-branch test yet often
 * have no sibling row, so sweeping them drops the whole project with no way back.
 */
export function isSleepingSweepExempt(
  isMainWorktree: boolean,
  alwaysShowDefaultBranchWorkspace: boolean | undefined
): boolean {
  return alwaysShowDefaultBranchWorkspace !== false && isMainWorktree
}

/** Whether a row survives the Workspace options filters; the sets are built once per call. */
// How the evaluator asks each kind of a row; the switch for each kind comes from WORKSPACE_KIND_SWITCH.
const KIND_READERS: Record<
  WorkspaceKind,
  <Row>(read: WorkspaceRowFactReader<Row>, row: Row) => boolean
> = {
  defaultBranch: (read, row) => read.isDefaultBranch(row),
  automationCreated: (read, row) => read.isAutomationCreated(row),
  cliCreated: (read, row) => read.isCliCreated(row),
  detachedHead: (read, row) => read.isDetachedHead(row)
}

/** Whether a row with these tags passes a tag filter; an empty filter keeps every row. */
export function matchesTagFilter(
  rowTags: readonly string[] | undefined,
  filter: readonly string[] | undefined
): boolean {
  return !filter?.length || rowHasAnyTag(rowTags, new Set(filter))
}

function rowHasAnyTag(
  rowTags: readonly string[] | undefined,
  wanted: ReadonlySet<string>
): boolean {
  return rowTags?.some((tag) => wanted.has(normalizeTagName(tag))) === true
}

/** Rows a non-empty tag filter drops only because their host reports no tags at all. */
export function countRowsWithoutTagSupport<Row>(
  rows: readonly Row[],
  read: Pick<WorkspaceRowFactReader<Row>, 'tags'>
): number {
  return rows.filter((row) => read.tags?.(row) === undefined).length
}

function buildWorkspaceRowPredicate<Row>(
  filters: WorkspaceRowFilters,
  read: WorkspaceRowFactReader<Row>
): (row: Row) => boolean {
  const repoIds = filters.filterRepoIds.length > 0 ? new Set(filters.filterRepoIds) : null
  const hostIds = filters.visibleHostIds ? new Set(filters.visibleHostIds) : null
  const tagNames = filters.tags?.length ? new Set(filters.tags) : null
  return (row) => {
    if (read.isArchived(row) || read.isInHiddenProject?.(row)) {
      return false
    }
    if (filters.hideWorkspacesFromOtherDevices && read.isOtherClient(row)) {
      return false
    }
    if (hostIds) {
      const hostId = read.hostId(row)
      if (hostId === null || !hostIds.has(hostId)) {
        return false
      }
    }
    if (tagNames && !rowHasAnyTag(read.tags?.(row), tagNames)) {
      return false
    }
    if (read.isFolderWorkspace(row)) {
      return true
    }
    if (isHiddenByKindSwitch(filters, (kind) => KIND_READERS[kind](read, row))) {
      return false
    }
    if (repoIds && !repoIds.has(read.repoId(row))) {
      return false
    }
    // Why the explicit hide above still wins: the exemption only shields a row from the sweep.
    return (
      !filters.hideSleepingWorkspaces ||
      isSleepingSweepExempt(read.isMainWorktree(row), filters.alwaysShowDefaultBranchWorkspace) ||
      !read.isSleeping(row)
    )
  }
}

/** The rows the Workspace options filters keep, in their given order. */
export function filterWorkspaceRows<Row>(
  rows: readonly Row[],
  filters: WorkspaceRowFilters,
  read: WorkspaceRowFactReader<Row>
): Row[] {
  return rows.filter(buildWorkspaceRowPredicate(filters, read))
}

/**
 * The options button's badge: one per narrowing filter, plus one per selected project.
 * Why only known repos: a stale id left behind by a removed repo must not read as a filter.
 */
/** The filters `target` sets differently from `current`; the exemption's absence means on. */
export function changedWorkspaceRowFilters(
  current: WorkspaceRowFilters,
  target: WorkspaceRowFilters
): Partial<WorkspaceRowFilters> {
  const changed: Partial<WorkspaceRowFilters> = {}
  for (const key of WORKSPACE_ROW_FILTER_KEYS) {
    const from = comparableFilterValue(current, key)
    const to = comparableFilterValue(target, key)
    const same =
      Array.isArray(from) && Array.isArray(to)
        ? from.length === to.length && from.every((value, i) => value === to[i])
        : from === to
    if (!same) {
      Object.assign(changed, { [key]: target[key] })
    }
  }
  return changed
}

function comparableFilterValue(
  filters: WorkspaceRowFilters,
  key: keyof WorkspaceRowFilters
): WorkspaceRowFilters[keyof WorkspaceRowFilters] {
  if (key === 'tags') {
    return filters.tags ?? []
  }
  return key === 'alwaysShowDefaultBranchWorkspace'
    ? filters.alwaysShowDefaultBranchWorkspace !== false
    : filters[key]
}

/** The filters set away from their defaults: what Clear filters resets. */
export function activeWorkspaceRowFilterKeys(
  filters: WorkspaceRowFilters
): (keyof WorkspaceRowFilters)[] {
  return WORKSPACE_ROW_FILTER_KEYS.filter(
    (key) => key in changedWorkspaceRowFilters(filters, NO_WORKSPACE_ROW_FILTERS)
  )
}

/** The badge count: each active filter once, projects one per selected known project. */
/** Pluralized "N filter(s)" for an options trigger's tooltip and accessibility label. */
export function formatActiveFilterLabel(count: number): string {
  return `${count} ${count === 1 ? 'filter' : 'filters'}`
}

/** The active-filter count as an options trigger's corner badge shows it. */
export function formatActiveFilterBadge(count: number): string {
  return count > 9 ? '9+' : String(count)
}

export function countActiveWorkspaceFilters(
  filters: WorkspaceRowFilters,
  knownRepoIds: readonly string[]
): number {
  const counted = activeWorkspaceRowFilterKeys(filters).filter(
    (key) =>
      key !== 'filterRepoIds' &&
      // Why: the exemption only narrows the list while sleeping workspaces are swept.
      (key !== 'alwaysShowDefaultBranchWorkspace' || filters.hideSleepingWorkspaces)
  )
  const selectedRepoCount = knownRepoIds.filter((id) => filters.filterRepoIds.includes(id)).length
  return counted.length + selectedRepoCount
}
