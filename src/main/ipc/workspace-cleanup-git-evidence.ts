import { createHash } from 'node:crypto'
import {
  canProveUnchangedByStamp,
  readWorktreePathsDiffStamp
} from '../git/source-control/worktree-diff-stamp'
import { getStatus } from '../git/status'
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
import { getWorktreeSharedLinkPaths } from '../git/worktree-shared-directories'
import {
  resolveWorkspaceCleanupWorktreeGitRoute,
  type WorkspaceCleanupGitRoute
} from './workspace-cleanup-git-route'
import { getCleanupPrunableRegistrationHead } from '../workspace-cleanup-prunable-registration'

export type WorkspaceCleanupGitEvidence = {
  clean: boolean | null
  upstreamAhead: number | null
  upstreamBehind: number | null
  checkedAt: number | null
  dirtyFileCount?: number | null
  dirtyFingerprint?: string
  prunableRegistrationHead?: string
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

async function fingerprintDirtyCheckout(
  worktreePath: string,
  status: GitStatusResult
): Promise<string | undefined> {
  if (status.didHitLimit || status.entries.some(({ submodule }) => submodule)) {
    return undefined
  }
  const rows = status.entries
    .map(({ path, oldPath, area, status, conflictKind }) =>
      JSON.stringify([path, oldPath, area, status, conflictKind])
    )
    .sort()
  const paths = [...new Set(status.entries.map(({ path }) => path))].sort()
  const stamp = await readWorktreePathsDiffStamp(worktreePath, paths)
  if (!stamp || !canProveUnchangedByStamp(stamp)) {
    return undefined
  }
  return createHash('sha256')
    .update(JSON.stringify([rows, stamp.value]))
    .digest('hex')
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
  if (checkPrunableRegistrations && worktree.prunable) {
    const head = await withWorkspaceCleanupTimeout(
      () => getCleanupPrunableRegistrationHead(worktree),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out checking the missing workspace folder.',
      signal
    )
    return head
      ? {
          ...createEmptyWorkspaceCleanupGitEvidence(),
          clean: true,
          checkedAt,
          prunableRegistrationHead: head
        }
      : gitStatusErrorEvidence()
  }
  const sharedLinkPaths = getWorktreeSharedLinkPaths(repo)
  let status: GitStatusResult
  try {
    status = await withWorkspaceCleanupTimeout(
      (signal) =>
        getStatus(worktree.path, {
          includeLineStats: false,
          signal,
          ...(sharedLinkPaths.length > 0 ? { sharedLinkPaths } : {})
        }),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out reading git status.',
      signal
    )
  } catch (error) {
    if (error instanceof WorkspaceCleanupScanCancelledError) {
      throw error
    }
    return gitStatusErrorEvidence()
  }
  if (status.upstreamStatus === undefined) {
    return gitStatusErrorEvidence()
  }

  const clean = status.entries.length === 0
  const { hasUpstream, ahead, behind } = status.upstreamStatus
  const upstreamAhead = hasUpstream ? ahead : null
  const upstreamBehind = hasUpstream ? behind : null
  const atRiskLocalFiles = await readCleanupAtRiskLocalFiles(worktree, repo, signal)
  const dirtyFingerprint =
    clean || checkPrunableRegistrations
      ? undefined
      : await withWorkspaceCleanupTimeout(
          () => fingerprintDirtyCheckout(worktree.path, status),
          WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
          'Timed out checking changed workspace files.',
          signal
        ).catch((error: unknown) => {
          if (error instanceof WorkspaceCleanupScanCancelledError) {
            throw error
          }
          return undefined
        })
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
  let headOnRemote = false
  // Commits already in the base, a merged review or the coordinator's branch are not at risk, even after a squash rewrote them.
  if (!isWorkspaceCleanupHeadLanded(merge)) {
    if (upstreamAhead !== null && upstreamAhead > 0) {
      blockers.push('unpushed-commits')
    } else if (clean) {
      // A deleted remote branch still reads as an upstream 0 ahead; only `--remotes` proves the commits exist there.
      const unpushedCommitCount = await readWorkspaceCleanupUnpushedCommitCount(worktree, signal)
      if (unpushedCommitCount === null) {
        blockers.push('unknown-base')
      } else if (unpushedCommitCount > 0) {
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
