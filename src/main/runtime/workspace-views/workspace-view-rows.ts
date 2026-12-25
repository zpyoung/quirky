import {
  LOCAL_EXECUTION_HOST_ID,
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host'
import {
  workspaceActivityCutoff,
  workspaceActivityTime
} from '../../../shared/fork-workspace-activity-window/workspace-activity-recency'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import { indexHiddenProjects } from '../../../shared/hidden-projects'
import type { Repo } from '../../../shared/repo-types'
import type {
  RuntimeWorktreePsSummary,
  RuntimeWorktreeRecord
} from '../../../shared/runtime-worktree-contracts'
import {
  NO_LIVE_SMART_SORT_SOURCES,
  rankWorktreesForSort
} from '../../../shared/sidebar-list/smart-sort'
import {
  readWorkspaceReviewPR,
  type PRCacheView
} from '../../../shared/sidebar-list/workspace-review-facts'
import {
  isHiddenByReviewFilters,
  resolveWorkspaceReview,
  type WorkspaceReviewResolution
} from '../../../shared/sidebar-list/workspace-review-resolution'
import { withOwnerRepos } from '../../../shared/sidebar-list/workspace-rows'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  isWorkspaceOwnedBySomeoneElse
} from '../../../shared/workspace-creator-visibility'
import { parseWorkspaceKey } from '../../../shared/workspace-scope'
import { needsYouReasons } from '../../../shared/workspace-view/needs-you'
import {
  filterWorkspaceRows,
  type WorkspaceRowFactReader
} from '../../../shared/workspace-view/workspace-row-filters'
import type { WorkspaceViewSummary } from '../../../shared/workspace-view/workspace-view-listing'
import { matchingTags } from '../../../shared/worktree-tags/inherited-tags'
import {
  isAutomationGeneratedWorkspace,
  isCliCreatedWorkspace,
  isDefaultBranchWorkspace,
  isDetachedHeadWorkspace
} from '../../../shared/worktree/workspace-kinds'

export type WorkspaceViewRowInputs = {
  worktrees: readonly RuntimeWorktreeRecord[]
  /** worktree.ps rows: the live activity, attention and project names the records lack. */
  psRows: readonly RuntimeWorktreePsSummary[]
  repos: readonly Repo[]
  prCache: PRCacheView<PRInfo>
  /** This machine's workspaces with an open Needs you item; null when it keeps no such list. */
  waitingWorktreeIds: ReadonlySet<string> | null
  /** Workspaces on any host with an open ask; this machine keeps the asks of its SSH panes too. */
  askingWorktreeIds: ReadonlySet<string>
  visitStampsOf: (hostId: ExecutionHostId) => Readonly<Record<string, number>> | undefined
  now: number
}

/**
 * The workspaces a view matches, in its order. It reads the sidebar's facts from this host's own
 * records, so a fact only the window knows (the open workspace, a review it never cached) leaves a
 * row in. Parents the sidebar draws only to hold a matching child are left out.
 */
export function selectWorkspaceViewRows(
  view: WorkspaceViewSummary,
  inputs: WorkspaceViewRowInputs
): RuntimeWorktreeRecord[] {
  const repoOf = new Map(
    withOwnerRepos(inputs.worktrees, inputs.repos).map(({ worktree, repo }) => [worktree, repo])
  )
  const hostIdOf = (worktree: RuntimeWorktreeRecord): ExecutionHostId =>
    getWorktreeExecutionHostId(worktree, repoOf.get(worktree))
  const psRowById = new Map(inputs.psRows.map((row) => [row.worktreeId, row]))
  // Why the host check: ps keeps one row per id, so another host's copy must not read this one.
  const psRowOf = (worktree: RuntimeWorktreeRecord): RuntimeWorktreePsSummary | undefined => {
    const row = psRowById.get(worktree.id)
    return row && (!row.hostId || row.hostId === hostIdOf(worktree)) ? row : undefined
  }
  const { activityFilters } = view
  const cutoff = workspaceActivityCutoff(
    activityFilters.activityWindow,
    activityFilters.activityCustomDays,
    inputs.now
  )
  const reviewOf = (worktree: RuntimeWorktreeRecord): WorkspaceReviewResolution => {
    const pr = readWorkspaceReviewPR(worktree, repoOf.get(worktree), inputs.prCache)
    return resolveWorkspaceReview(worktree, undefined, pr ? { data: pr } : undefined)
  }
  // As the window decides it: a host's Needs you list replaces the workspace's own waiting signals.
  const needsYou = (worktree: RuntimeWorktreeRecord): boolean => {
    const waiting =
      hostIdOf(worktree) === LOCAL_EXECUTION_HOST_ID
        ? inputs.waitingWorktreeIds?.has(worktree.id)
        : undefined
    const { prDisplay, effectiveReviewStaleMerged } = reviewOf(worktree)
    return (
      needsYouReasons({
        smartTier: waiting === undefined ? worktree.smartTier : undefined,
        hasPermissionRequest: waiting === undefined && psRowOf(worktree)?.status === 'permission',
        hasPendingAsk: waiting ?? inputs.askingWorktreeIds.has(worktree.id),
        isUnread: worktree.isUnread,
        unreadSource: worktree.unreadSource,
        checksFailing: !effectiveReviewStaleMerged && prDisplay?.status === 'failure',
        errored: false
      }).length > 0
    )
  }
  const isOutsideView = (worktree: RuntimeWorktreeRecord): boolean => {
    if (worktree.isArchived && activityFilters.hideArchivedWorkspaces) {
      return true
    }
    if (view.kind === 'needs-you') {
      return !needsYou(worktree)
    }
    if (
      cutoff !== null &&
      workspaceActivityTime(
        worktree,
        [inputs.visitStampsOf(hostIdOf(worktree))],
        repoOf.get(worktree)?.addedAt
      ) < cutoff
    ) {
      return true
    }
    return isHiddenByReviewFilters(reviewOf(worktree), activityFilters)
  }
  const hiddenProjects = indexHiddenProjects(inputs.repos, LOCAL_EXECUTION_HOST_ID)
  const facts: WorkspaceRowFactReader<RuntimeWorktreeRecord> = {
    // As the window folds them: a row the activity or review filters drop reads as archived.
    isArchived: isOutsideView,
    isInHiddenProject: hiddenProjects.isHidden,
    isFolderWorkspace: (worktree) => parseWorkspaceKey(worktree.id)?.type === 'folder',
    repoId: (worktree) => worktree.repoId,
    hostId: hostIdOf,
    isOtherClient: (worktree) =>
      isWorkspaceOwnedBySomeoneElse(worktree, EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT),
    isDefaultBranch: (worktree) => isDefaultBranchWorkspace(worktree, repoOf.get(worktree)),
    isAutomationCreated: isAutomationGeneratedWorkspace,
    isCliCreated: isCliCreatedWorkspace,
    isDetachedHead: isDetachedHeadWorkspace,
    isMainWorktree: (worktree) => worktree.isMainWorktree,
    isSleeping: (worktree) => psRowOf(worktree)?.hasHostSidebarActivity === false,
    tags: (worktree) => matchingTags(worktree.tags, worktree.inheritedTags)
  }
  const matching = filterWorkspaceRows(
    inputs.worktrees,
    { ...view.filters, filterRepoIds: hiddenProjects.filterIds(view.filters.filterRepoIds) },
    facts
  )
  return rankWorktreesForSort({
    worktrees: matching,
    sortBy: view.sortBy,
    latched: false,
    repoMap: new Map(inputs.psRows.map((row) => [row.repoId, { displayName: row.repo }])),
    now: inputs.now,
    sources: NO_LIVE_SMART_SORT_SOURCES
  }).sorted
}
