import type { GitStatusResult } from '../../shared/git-status-types'
import type { Repo } from '../../shared/repo-types'
import type { Worktree } from '../../shared/worktree/types'
import type { PRInfo } from '../../shared/github/pull-request-types'
import type { PRCacheView } from '../../shared/sidebar-list/workspace-review-facts'
import {
  isWorkspaceCleanupHeadLanded,
  type WorkspaceCleanupBlocker,
  type WorkspaceCleanupMergeEvidence
} from '../../shared/workspace-cleanup'
import {
  hasWorktreeAtRiskLocalFiles,
  type WorktreeAtRiskLocalFiles
} from '../../shared/worktree-at-risk-local-files'
import { readWorktreeAtRiskLocalFiles } from '../worktree-at-risk-local-files'
import {
  readWorkspaceCleanupMergeEvidence,
  readWorkspaceCleanupUnpushedCommitCount,
  type WorkspaceCleanupRepoRefs
} from './workspace-cleanup-merge-evidence'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  throwIfWorkspaceCleanupScanAborted,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'
import {
  resolveWorkspaceCleanupWorktreeGitRoute,
  type WorkspaceCleanupGitRoute
} from './workspace-cleanup-git-route'
import { readCleanupPrunableRegistration } from '../workspace-cleanup-prunable-registration'
import {
  readWorkspaceCleanupRemovalEvidence,
  type WorkspaceCleanupRemovalEvidence
} from '../workspace-cleanup-removal-review'

export type WorkspaceCleanupGitEvidence = {
  clean: boolean | null
  upstreamAhead: number | null
  upstreamBehind: number | null
  checkedAt: number | null
  dirtyFileCount?: number | null
  dirtyFingerprint?: string
  removalReceipt?: string
  unpushedCommitCount?: number | null
  prunableRegistration?: string
  merge?: WorkspaceCleanupMergeEvidence
  /** HEAD is reachable from a local remote-tracking ref (as of the last fetch). */
  headOnRemote?: boolean
  atRiskLocalFiles: WorktreeAtRiskLocalFiles | null
  blockers: WorkspaceCleanupBlocker[]
}

/** Unique changed paths; null when the status read was capped, since the total is then unknown. */
export function countWorkspaceCleanupDirtyFiles(
  status: Pick<GitStatusResult, 'entries' | 'didHitLimit'>
): number | null {
  return status.didHitLimit ? null : new Set(status.entries.map((entry) => entry.path)).size
}

export function createEmptyWorkspaceCleanupGitEvidence(): WorkspaceCleanupGitEvidence {
  return {
    clean: null,
    upstreamAhead: null,
    upstreamBehind: null,
    checkedAt: null,
    atRiskLocalFiles: null,
    blockers: []
  }
}

function gitStatusErrorEvidence(): WorkspaceCleanupGitEvidence {
  return { ...createEmptyWorkspaceCleanupGitEvidence(), blockers: ['git-status-error'] }
}

export async function readWorkspaceCleanupGitEvidence(
  worktree: Worktree,
  repo: Repo,
  repoRoute: WorkspaceCleanupGitRoute,
  prCache: PRCacheView<PRInfo>,
  repoRefs: WorkspaceCleanupRepoRefs,
  options: {
    signal?: AbortSignal
    coordinatorBranch?: string | null
    checkPrunableRegistrations?: boolean
  }
): Promise<WorkspaceCleanupGitEvidence> {
  const { signal, coordinatorBranch, checkPrunableRegistrations } = options
  const route = resolveWorkspaceCleanupWorktreeGitRoute(repoRoute, worktree, repo)
  if (route.kind === 'host-mismatch') {
    // Refusing beats reading one host's checkout and labelling the row with the other's.
    console.warn(
      `Workspace cleanup skipped git for ${worktree.id}: listed on ${route.listedHostId}, owned by ${route.hostId}`
    )
    return gitStatusErrorEvidence()
  }
  // An unreachable remote host is an error, never a licence to read this machine's checkout.
  if (route.kind === 'ssh') {
    return gitStatusErrorEvidence()
  }
  const checkedAt = Date.now()
  if (checkPrunableRegistrations && (worktree.locked || worktree.removalError)) {
    return gitStatusErrorEvidence()
  }
  if (checkPrunableRegistrations && worktree.prunable) {
    const registration = await withWorkspaceCleanupTimeout(
      (signal) => readCleanupPrunableRegistration(repo, worktree, signal),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out checking the missing workspace folder.',
      signal
    )
    return registration
      ? {
          ...createEmptyWorkspaceCleanupGitEvidence(),
          clean: true,
          checkedAt,
          prunableRegistration: registration.fingerprint
        }
      : gitStatusErrorEvidence()
  }
  let review: WorkspaceCleanupRemovalEvidence
  try {
    review = await readWorkspaceCleanupRemovalEvidence(
      repo,
      worktree.path,
      !checkPrunableRegistrations,
      signal,
      checkPrunableRegistrations
    )
  } catch (error) {
    if (error instanceof WorkspaceCleanupScanCancelledError) {
      throw error
    }
    return gitStatusErrorEvidence()
  }
  const { status, dirtyFingerprint, removalReceipt, unpushedCommitCount } = review
  if (
    status.upstreamStatus === undefined ||
    (checkPrunableRegistrations && (status.readError || status.head !== worktree.head))
  ) {
    return gitStatusErrorEvidence()
  }

  const clean = status.entries.length === 0
  const { hasUpstream, ahead, behind } = status.upstreamStatus
  const upstreamAhead = hasUpstream ? ahead : null
  const upstreamBehind = hasUpstream ? behind : null
  const atRiskLocalFiles = await readCleanupAtRiskLocalFiles(worktree, repo, signal)
  const blockers: WorkspaceCleanupBlocker[] = []
  if (!clean) {
    blockers.push('dirty-files')
  }
  if (hasWorktreeAtRiskLocalFiles(atRiskLocalFiles)) {
    blockers.push('ignored-files')
  }

  const merge = await readWorkspaceCleanupMergeEvidence(
    worktree,
    repo,
    prCache,
    repoRefs,
    signal,
    coordinatorBranch
  )
  let headOnRemote = unpushedCommitCount === 0
  if (unpushedCommitCount !== undefined) {
    if (unpushedCommitCount === null) {
      blockers.push('unknown-base')
    } else if (unpushedCommitCount > 0) {
      blockers.push('unpushed-commits')
    }
  } else if (!isWorkspaceCleanupHeadLanded(merge)) {
    // The automatic runner retains its existing merged/base/coordinator policy.
    if (upstreamAhead !== null && upstreamAhead > 0) {
      blockers.push('unpushed-commits')
    } else if (clean) {
      // A deleted remote branch still reads as an upstream 0 ahead; only `--remotes` proves the commits exist there.
      const commitCount = await readWorkspaceCleanupUnpushedCommitCount(worktree.path, signal)
      if (commitCount === null) {
        blockers.push('unknown-base')
      } else if (commitCount > 0) {
        blockers.push('unpushed-commits')
      } else {
        headOnRemote = true
      }
    }
  }

  return {
    clean,
    upstreamAhead,
    upstreamBehind,
    checkedAt,
    dirtyFileCount: countWorkspaceCleanupDirtyFiles(status),
    ...(dirtyFingerprint ? { dirtyFingerprint } : {}),
    ...(removalReceipt ? { removalReceipt } : {}),
    ...(unpushedCommitCount !== undefined ? { unpushedCommitCount } : {}),
    ...(merge ? { merge } : {}),
    ...(headOnRemote ? { headOnRemote } : {}),
    atRiskLocalFiles,
    blockers: [...new Set(blockers)]
  }
}

async function readCleanupAtRiskLocalFiles(
  worktree: Worktree,
  repo: Repo,
  signal?: AbortSignal
): Promise<WorktreeAtRiskLocalFiles> {
  try {
    return await readWorktreeAtRiskLocalFiles({
      worktreePath: worktree.path,
      mainCheckoutPath: repo.path,
      gitOptions: signal ? { signal } : {},
      deadlineMs: WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS
    })
  } catch (error) {
    throwIfWorkspaceCleanupScanAborted(signal)
    throw error
  }
}
