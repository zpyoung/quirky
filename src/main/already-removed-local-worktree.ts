import type { RemoveWorktreeResult } from '../shared/worktree/create-types'
import type { GitWorktreeInfo } from '../shared/worktree/types'
import { deleteBranchOfUnregisteredWorktree } from './git/worktree-removal'
import {
  normalizeLocalBranchRef,
  type GitWorktreeExecOptions
} from './git/worktree-operation-options'
import { isWorktreePathMissing } from './worktree-removal-safety'
import { runWorktreeChangeInvalidators } from './ipc/worktree-change-invalidators'

/**
 * Whether the checkout and its Git row are both gone, e.g. an archive hook ran `git worktree
 * remove` itself. A row still on the same branch (or, when detached, at the same commit) means the
 * worktree moved instead, so the delete must refuse.
 */
export async function isWorktreeRemovedByArchiveHook(
  registered: Pick<GitWorktreeInfo, 'path' | 'branch' | 'head'>,
  refreshedWorktrees: readonly Pick<GitWorktreeInfo, 'branch' | 'head'>[]
): Promise<boolean> {
  const { branch, head, path } = registered
  return (
    !refreshedWorktrees.some(
      (worktree) => worktree.branch === branch && (branch !== '' || worktree.head === head)
    ) && (await isWorktreePathMissing(path))
  )
}

/** Finishes a delete whose checkout and Git row are already gone: terminals, then the branch. */
export async function finishAlreadyRemovedLocalWorktree(args: {
  repoId: string
  repoPath: string
  worktree: Pick<GitWorktreeInfo, 'path' | 'branch' | 'head'>
  deleteBranch: boolean
  localOptions: GitWorktreeExecOptions
  acquireWatcherRemoval: (path: string) => Promise<{ finish: (removed: boolean) => Promise<void> }>
  teardown: () => Promise<void>
}): Promise<RemoveWorktreeResult> {
  const { path, branch, head } = args.worktree
  const gate = await args.acquireWatcherRemoval(path)
  let removed = false
  try {
    await args.teardown()
    const branchName = normalizeLocalBranchRef(branch)
    const result = await deleteBranchOfUnregisteredWorktree(
      args.repoPath,
      path,
      branchName ? { name: branchName, head } : null,
      { ...args.localOptions, deleteBranch: args.deleteBranch }
    )
    removed = true
    runWorktreeChangeInvalidators(args.repoId)
    return result
  } finally {
    await gate.finish(removed)
  }
}
