import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition,
  Worktree
} from '../../../../shared/worktree/types'
import { getWorkspaceStatus } from '../../../../shared/workspace-statuses'
import type { AppState } from '@/store/types'
import {
  isWorkspaceStatusAllowedOnHost,
  type HostStatusColumnInputs
} from '@/store/host-workspace-status-columns'
import { findRepoForHost } from '@/store/slices/repo-host-identity'
import { getWorkspaceReviewCacheEntries } from './fork-workspace-review-filters/workspace-review-filter'
import { resolveWorkspaceReview } from '../../../../shared/sidebar-list/workspace-review-resolution'

export type WorkspaceKanbanReviewContext = Pick<
  AppState,
  'repos' | 'prCache' | 'hostedReviewCache'
> &
  HostStatusColumnInputs

/** Captures the review evidence and column ownership used to interpret an explicit status move. */
export function getWorkspaceKanbanReviewContext(
  state: Pick<AppState, 'repos' | 'prCache' | 'hostedReviewCache'> & HostStatusColumnInputs
): WorkspaceKanbanReviewContext {
  return {
    repos: state.repos,
    prCache: state.prCache,
    hostedReviewCache: state.hostedReviewCache,
    workspaceStatuses: state.workspaceStatuses,
    hostWorkspaceStatuses: state.hostWorkspaceStatuses,
    removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds
  }
}

/** Identifies a confirmed merged revision, independently of cache refreshes and check updates. */
export function getWorkspaceKanbanMergedReviewKey(
  worktree: Worktree,
  context: WorkspaceKanbanReviewContext
): string | null {
  const repo = findRepoForHost(context.repos, worktree.repoId, { hostId: worktree.hostId })
  const entries = repo && getWorkspaceReviewCacheEntries(worktree, repo, context)
  if (!entries) {
    return null
  }
  const { prDisplay, effectiveReviewStaleMerged } = resolveWorkspaceReview(
    worktree,
    entries.hostedReviewEntry,
    entries.prCacheEntry
  )
  return prDisplay?.state === 'merged' &&
    prDisplay.provider !== 'unsupported' &&
    !effectiveReviewStaleMerged
    ? JSON.stringify([
        worktree.repoId,
        worktree.branch,
        worktree.head,
        prDisplay.provider,
        prDisplay.number,
        prDisplay.url,
        'headSha' in prDisplay ? prDisplay.headSha : null
      ])
    : null
}

/** Projects confirmed merges into Done unless the user moved that merged revision elsewhere. */
export function getWorkspaceKanbanReviewStatus(
  worktree: Worktree,
  statuses: readonly WorkspaceStatusDefinition[],
  context: WorkspaceKanbanReviewContext
): WorkspaceStatus {
  const savedStatus = getWorkspaceStatus(worktree, statuses)
  if (
    !['todo', 'in-progress', 'in-review'].includes(savedStatus) ||
    !statuses.some((status) => status.id === 'completed') ||
    !isWorkspaceStatusAllowedOnHost(context, worktree, 'completed')
  ) {
    return savedStatus
  }
  const mergedKey = getWorkspaceKanbanMergedReviewKey(worktree, context)
  return mergedKey && mergedKey !== worktree.workspaceStatusReviewOverride
    ? 'completed'
    : savedStatus
}

/** Plans a move against the surface's displayed lane, preserving an explicit choice for this merge. */
export function getWorkspaceKanbanStatusUpdates(
  worktree: Worktree,
  status: WorkspaceStatus,
  statuses: readonly WorkspaceStatusDefinition[],
  context: WorkspaceKanbanReviewContext,
  surface: 'board' | 'sidebar' = 'board'
): Partial<WorktreeMeta> {
  const sourceStatus =
    surface === 'sidebar'
      ? getWorkspaceStatus(worktree, statuses)
      : getWorkspaceKanbanReviewStatus(worktree, statuses, context)
  if (!isWorkspaceStatusAllowedOnHost(context, worktree, status) || sourceStatus === status) {
    return {}
  }
  const mergedKey = getWorkspaceKanbanMergedReviewKey(worktree, context)
  return {
    workspaceStatus: status,
    ...(mergedKey && status !== 'completed' ? { workspaceStatusReviewOverride: mergedKey } : {})
  }
}
