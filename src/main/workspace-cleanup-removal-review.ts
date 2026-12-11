import { createHash, createHmac, randomBytes } from 'node:crypto'
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../shared/execution-host'
import type { GitStatusResult } from '../shared/git-status-types'
import { isFolderRepo } from '../shared/repo-kind'
import type { Repo } from '../shared/repo-types'
import { getStatus } from './git/status'
import { isFullGitObjectId } from './git/commit-object-ref'
import { offlineGitEnv } from './git/command-runner/git-process-env'
import { gitExecFileAsync } from './git/runner'
import { readWorkspaceCleanupUnpushedCommitCount } from './ipc/workspace-cleanup-merge-evidence'
import {
  canProveUnchangedByStamp,
  readWorktreeRemovalDiffStamp
} from './git/source-control/worktree-diff-stamp'
import { getWorktreeSharedLinkPaths } from './git/worktree-shared-directories'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  withWorkspaceCleanupTimeout
} from './ipc/workspace-cleanup-scan-primitives'
import {
  assertWorktreeCheckoutIdentity,
  readWorktreeCheckoutIdentity
} from './worktree-checkout-identity'

// A review does not survive a change of owner process, even if it serves the same catalog.
const reviewEpoch = randomBytes(32)

export type WorkspaceCleanupRemovalEvidence = {
  status: GitStatusResult
  unpushedCommitCount?: number | null
  dirtyFingerprint?: string
  removalReceipt?: string
}

export async function readWorkspaceCleanupRemovalEvidence(
  repo: Repo,
  path: string,
  issueReceipt: boolean,
  signal?: AbortSignal,
  fresh = issueReceipt
): Promise<WorkspaceCleanupRemovalEvidence> {
  return withWorkspaceCleanupTimeout(
    async (signal) => {
      const checkout =
        issueReceipt && isLocalGitRepo(repo)
          ? await readWorktreeCheckoutIdentity(path).catch(() => undefined)
          : undefined
      const sharedLinkPaths = getWorktreeSharedLinkPaths(repo)
      const status = await getStatus(path, {
        includeLineStats: false,
        ...(fresh ? { fresh: true } : {}),
        signal,
        ...(sharedLinkPaths.length > 0 ? { sharedLinkPaths } : {})
      })
      if (!issueReceipt || !status.head || !isFullGitObjectId(status.head) || status.readError) {
        return { status }
      }
      const unpushedCommitCount = await readWorkspaceCleanupUnpushedCommitCount(
        path,
        signal,
        status.head
      )
      const evidence = { status, unpushedCommitCount }
      if (
        unpushedCommitCount !== 0 ||
        !checkout?.marker ||
        !checkout.gitdir ||
        !status.upstreamStatus ||
        status.didHitLimit
      ) {
        return evidence
      }
      const dirtyFingerprint = status.entries.length
        ? await fingerprintDirtyCheckout(path, status)
        : undefined
      if (status.entries.length && !dirtyFingerprint) {
        return evidence
      }
      try {
        await assertWorktreeCheckoutIdentity(path, checkout)
        const { stdout } = await gitExecFileAsync(['rev-parse', '--verify', 'HEAD'], {
          cwd: path,
          env: offlineGitEnv(),
          signal
        })
        if (stdout.trim() !== status.head) {
          return { status, unpushedCommitCount: null }
        }
      } catch {
        return { status, unpushedCommitCount: null }
      }
      const removalReceipt = createHmac('sha256', reviewEpoch)
        .update(
          JSON.stringify([
            repo.id,
            repo.path,
            repo.addedAt,
            path,
            checkout,
            status.head,
            status.branch,
            unpushedCommitCount,
            dirtyFingerprint
          ])
        )
        .digest('hex')
      return { ...evidence, dirtyFingerprint, removalReceipt }
    },
    WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
    'Timed out checking workspace removal evidence.',
    signal
  )
}

async function fingerprintDirtyCheckout(
  path: string,
  status: GitStatusResult
): Promise<string | undefined> {
  if (status.entries.some((entry) => entry.submodule || entry.path.endsWith('/'))) {
    return undefined
  }
  const rows = status.entries
    .map(({ path, oldPath, area, status, conflictKind }) =>
      JSON.stringify([path, oldPath, area, status, conflictKind])
    )
    .sort()
  const paths = new Set<string>()
  for (const entry of status.entries) {
    paths.add(entry.path)
    if (entry.oldPath) {
      paths.add(entry.oldPath)
    }
  }
  const stamp = await readWorktreeRemovalDiffStamp(path, [...paths].sort())
  if (!stamp || !canProveUnchangedByStamp(stamp)) {
    return undefined
  }
  return createHash('sha256')
    .update(JSON.stringify([rows, stamp.value]))
    .digest('hex')
}

export function workspaceCleanupReviewCurrent(
  getRepo: () => Repo | undefined,
  path: string,
  receipt: string
): () => Promise<void> {
  return async () => {
    const repo = getRepo()
    // No Git read is allowed against a stale or non-local owner.
    if (isLocalGitRepo(repo)) {
      const evidence = await readWorkspaceCleanupRemovalEvidence(repo, path, true).catch(
        () => undefined
      )
      const owner = getRepo()
      if (
        evidence &&
        isLocalGitRepo(owner) &&
        owner.id === repo.id &&
        owner.path === repo.path &&
        owner.addedAt === repo.addedAt
      ) {
        if ((evidence.unpushedCommitCount ?? 0) > 0) {
          throw new Error('This workspace has unpushed commits. Bulk cleanup left it in place.')
        }
        if (evidence.removalReceipt === receipt) {
          return
        }
      }
    }
    throw new Error('Workspace changed after confirmation. Refresh to review it before removing.')
  }
}

function isLocalGitRepo(repo: Repo | undefined): repo is Repo {
  return (
    repo !== undefined &&
    !repo.connectionId &&
    !isFolderRepo(repo) &&
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
  )
}
