import type { GitWorktreeInfo } from '../shared/worktree/types'
import { gitExecFileAsync } from './git/runner'
import { gitExecOptions } from './git/worktree-operation-options'
import type { LocalProjectWorktreeGitOptions } from './project-runtime-git-options'
import type { WorktreeRemovalHomeAuthority } from './worktree-removal-home-guard'
import { findRegisteredDeletableWorktree, isWorktreePathMissing } from './worktree-removal-safety'

// `git worktree add` holds this lock only while it runs, and creates the checkout right after taking it.
const GIT_WORKTREE_ADD_LOCK_REASON = 'initializing'

/** Like findRegisteredDeletableWorktree, but first runs `git worktree unlock` on a died add whose checkout is gone: Git never marks a locked row prunable. */
export async function findRegisteredWorktreeReleasingDiedAddLock(
  repoPath: string,
  worktreePath: string,
  worktrees: readonly GitWorktreeInfo[],
  home: WorktreeRemovalHomeAuthority,
  options: LocalProjectWorktreeGitOptions
): Promise<GitWorktreeInfo | null> {
  const worktree = findRegisteredDeletableWorktree(repoPath, worktreePath, worktrees, home)
  if (
    !worktree?.locked ||
    worktree.lockReason !== GIT_WORKTREE_ADD_LOCK_REASON ||
    !(await isWorktreePathMissing(worktree.path))
  ) {
    return worktree
  }
  await gitExecFileAsync(
    ['worktree', 'unlock', '--', worktree.path],
    gitExecOptions(repoPath, options)
  )
  const { locked: _locked, lockReason: _lockReason, ...unlocked } = worktree
  return unlocked
}
