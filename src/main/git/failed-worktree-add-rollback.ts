import { findRegisteredLinkedWorktree } from './worktree-add-missing-registration'
import {
  normalizeLocalBranchRef,
  type AddWorktreeOptions,
  type FailedWorktreeCreateError
} from './worktree-operation-options'
import { removeWorktree } from './worktree-removal'

export function markWorktreeCreateCleanupFailed(
  error: FailedWorktreeCreateError,
  worktreePath: string
): void {
  error.cleanupFailed = true
  // Why: surface that manual cleanup may be needed, else a half-created worktree lingers silently on disk.
  error.message = `${error.message} (cleanup also failed — the partially created worktree at "${worktreePath}" may need manual removal)`
}

/**
 * `git worktree add` exits with its post-checkout hook's status, so a failed add can still leave a
 * finished worktree. The caller must have seen `worktreePath` absent before the add.
 */
export async function rollBackFailedWorktreeAdd(
  repoPath: string,
  worktreePath: string,
  branch: string,
  { checkoutExistingBranch }: AddWorktreeOptions,
  error: unknown
): Promise<void> {
  try {
    const created = await findRegisteredLinkedWorktree(repoPath, worktreePath, {})
    // A lock means a killed add is still cleaning up after itself.
    if (
      !created ||
      created.locked ||
      normalizeLocalBranchRef(created.branch) !== normalizeLocalBranchRef(branch)
    ) {
      return
    }
    await removeWorktree(repoPath, worktreePath, true, {
      deleteBranch: !checkoutExistingBranch,
      forceBranchDelete: !checkoutExistingBranch,
      knownRemovedWorktree: created
    })
  } catch (cleanupError) {
    console.warn(`addWorktree: failed to roll back ${worktreePath} after failed add`, cleanupError)
    if (error instanceof Error) {
      markWorktreeCreateCleanupFailed(error, worktreePath)
    }
  }
}
