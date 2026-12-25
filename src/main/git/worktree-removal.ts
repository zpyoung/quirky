import { lstat } from 'node:fs/promises'
import type { RemoveWorktreeResult } from '../../shared/worktree/create-types'
import { assertWorktreeUnlockedForRemoval } from '../../shared/worktree/removal'
import { removeHostTree } from '../host-tree-removal'
import { withSpan } from '../observability/tracer'
import { gitExecFileAsync } from './runner'
import { runWithGitReadCacheInvalidation } from './status'
import { deleteBranchAfterWorktreeRemoval, localBranchExists } from './worktree-branch-removal'
import {
  preserveDetachedHeadAfterWorktreeRemoval,
  readDetachedHeadBeforeRemoval
} from './detached-worktree-head-preservation'
import type { RemoveWorktreeOptions } from './worktree-operation-options'
import { getErrorCode, gitExecOptions, normalizeLocalBranchRef } from './worktree-operation-options'
import { areWorktreePathsEqual } from './worktree-path-comparison'
import { withRepoRefMaintenancePaused } from './local-repo-ref-maintenance'
import { bumpWorktreeScanGeneration, listWorktrees } from './worktree-scan-cache'
import { invalidateSparseCheckoutState } from './worktree-sparse-checkout-cache'
import { runUnderWorktreeDeleteLimit } from './worktree-delete-limit'
import { runKeyedSerializedOperation } from '../cli/keyed-promise-queue'
import { removeMissingWorktreeRegistration } from './missing-worktree-registration-removal'
import { tryRecoverMissingGitLinkRemovalError } from './prunable-worktree-registration-removal'

export { localBranchExists, removeMissingWorktreeRegistration }

const branchCleanupQueueByRepo = new Map<string, Promise<void>>()

/**
 * Remove a worktree.
 */
export async function removeWorktree(
  repoPath: string,
  worktreePath: string,
  force = false,
  // forceBranchDelete: for failed-creation rollback (fresh branch, no user work); user deletes leave it false so unmerged commits survive.
  options: RemoveWorktreeOptions = {}
): Promise<RemoveWorktreeResult> {
  try {
    // Removal deletes branches, and a ref deletion needs the packed-refs lock a
    // running idle pack holds while it rewrites. Waits that window out; the
    // prune phase that follows it is concurrency-safe and is left to finish.
    return await withRepoRefMaintenancePaused('worktree-remove', () =>
      runWithGitReadCacheInvalidation(() =>
        performRemoveWorktree(repoPath, worktreePath, force, options)
      )
    )
  } finally {
    invalidateSparseCheckoutState(repoPath, worktreePath)
    bumpWorktreeScanGeneration(repoPath)
  }
}

async function performRemoveWorktree(
  repoPath: string,
  worktreePath: string,
  force = false,
  options: RemoveWorktreeOptions = {}
): Promise<RemoveWorktreeResult> {
  const removedWorktree =
    options.knownRemovedWorktree ??
    (await listWorktrees(repoPath, options)).find((worktree) =>
      areWorktreePathsEqual(worktree.path, worktreePath)
    )
  const branchName = normalizeLocalBranchRef(removedWorktree?.branch ?? '')
  const branchHead = removedWorktree?.head ?? ''
  // failed-creation rollback discards its checkout; user deletes keep detached commits
  let detachedHead = branchName || options.forceBranchDelete ? '' : branchHead

  // Why: callers outside the IPC/runtime preflight must not bypass Git's lock contract or rely on localized stderr after side effects.
  assertWorktreeUnlockedForRemoval(removedWorktree)

  // Why no timeout: this is a write, so none applies by default, and Git deletes the whole checkout
  // here (prod p90 29 s); a deadline would kill a legitimate large delete halfway through.
  const execOptions = {
    ...gitExecOptions(repoPath, options),
    ...(options.checkoutDeleteSignal ? { signal: options.checkoutDeleteSignal } : {}),
    admissionExempt: true as const
  }
  const args = ['worktree', 'remove']
  if (force) {
    args.push('--force')
  }
  args.push(worktreePath)
  await runUnderWorktreeDeleteLimit(async () => {
    detachedHead = await readDetachedHeadBeforeRemoval(worktreePath, detachedHead, options)
    try {
      await gitExecFileAsync(args, execOptions)
    } catch (error) {
      // Git cannot validate a checkout whose .git it lost; unregister just that dead worktree
      if (
        await tryRecoverMissingGitLinkRemovalError({
          repoPath,
          targetPath: worktreePath,
          options: { ...options, force }
        })
      ) {
        return
      }
      throw error
    }
    await removeCheckoutLeftByGit(worktreePath)
  })

  if (!branchName) {
    return detachedHead
      ? preserveHeadOfRemovedWorktree(repoPath, worktreePath, detachedHead, options)
      : { branchDeleted: false, branchDeleteOutcome: 'detached' }
  }
  if (options.deleteBranch === false) {
    return { branchDeleted: false, branchDeleteOutcome: 'skipped' }
  }

  return deleteBranchOfRemovedWorktree(repoPath, branchName, branchHead, options)
}

function preserveHeadOfRemovedWorktree(
  repoPath: string,
  worktreePath: string,
  head: string,
  options: RemoveWorktreeOptions
): Promise<RemoveWorktreeResult> {
  return runKeyedSerializedOperation(branchCleanupQueueByRepo, repoPath, () =>
    withSpan('worktree.remove.detached_head_preserve', () =>
      preserveDetachedHeadAfterWorktreeRemoval(repoPath, worktreePath, head, options)
    )
  )
}

function deleteBranchOfRemovedWorktree(
  repoPath: string,
  branchName: string,
  branchHead: string,
  options: RemoveWorktreeOptions
): Promise<RemoveWorktreeResult> {
  // Why its own span: branch cleanup can reach the network (`fetch --prune`), so a stall here reads as
  // `git worktree remove` being slow unless it is timed separately.
  // Why serialized per repo: concurrent removals in one repo race `packed-refs.lock` and the
  // remote-tracking ref locks of `fetch --prune` (#2259); the checkout deletes above need not wait.
  return runKeyedSerializedOperation(branchCleanupQueueByRepo, repoPath, () =>
    withSpan('worktree.remove.branch_delete', () =>
      deleteBranchAfterWorktreeRemoval(repoPath, branchName, branchHead, options)
    )
  )
}

/**
 * Finishes a removal whose checkout is gone from disk: unregisters that one worktree, then the
 * branch. Deletes no files. `assertCheckoutGone` refuses while anything is still at the path.
 */
export async function finishUnregisteredWorktreeRemoval(
  repoPath: string,
  worktreePath: string,
  branch: { name: string; head: string },
  assertCheckoutGone: () => Promise<void>,
  options: RemoveWorktreeOptions = {}
): Promise<RemoveWorktreeResult> {
  await assertCheckoutGone()
  await removeMissingWorktreeRegistration(repoPath, worktreePath, options).catch((error: unknown) =>
    console.warn(`[git] unregistering ${worktreePath} failed`, error)
  )
  return deleteBranchOfUnregisteredWorktree(repoPath, worktreePath, branch, options)
}

/**
 * The branch step of a removal once Git no longer registers the checkout, whatever is left on disk:
 * proven-merged only, as `removeWorktree` does. An empty branch name means a detached checkout,
 * whose commits are kept on a new branch. Unregisters nothing and deletes no files.
 */
export async function deleteBranchOfUnregisteredWorktree(
  repoPath: string,
  worktreePath: string,
  branch: { name: string; head: string },
  options: RemoveWorktreeOptions = {}
): Promise<RemoveWorktreeResult> {
  try {
    if (!branch.name) {
      return branch.head && !options.forceBranchDelete
        ? await withRepoRefMaintenancePaused('worktree-remove', () =>
            preserveHeadOfRemovedWorktree(repoPath, worktreePath, branch.head, options)
          )
        : { branchDeleted: false, branchDeleteOutcome: 'detached' }
    }
    if (options.deleteBranch === false) {
      return { branchDeleted: false, branchDeleteOutcome: 'skipped' }
    }
    if (!(await localBranchExists(repoPath, branch.name, options))) {
      return { branchDeleted: false, branchDeleteOutcome: 'not-found' }
    }
    return await withRepoRefMaintenancePaused('worktree-remove', () =>
      deleteBranchOfRemovedWorktree(repoPath, branch.name, branch.head, options)
    )
  } finally {
    invalidateSparseCheckoutState(repoPath, worktreePath)
    bumpWorktreeScanGeneration(repoPath)
  }
}

// Why: Git can exit 0 with files still on disk; finish the delete Git already accepted instead of leaving it behind.
async function removeCheckoutLeftByGit(worktreePath: string): Promise<void> {
  try {
    await lstat(worktreePath)
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return
    }
    throw error
  }
  console.warn(`[git] worktree remove left files at "${worktreePath}"; deleting them`)
  await removeHostTree(worktreePath)
}
