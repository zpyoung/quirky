import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { RemoveWorktreeResult } from '../shared/worktree/create-types'
import type { GitWorktreeInfo } from '../shared/worktree/types'
import { describeProcessesWorkingIn } from './directory-cwd-processes'
import { listWorktreesStrict } from './git/worktree'
import { getErrorCode } from './git/worktree-operation-options'
import { areWorktreePathsEqual } from './git/worktree-path-comparison'
import { removeHostTree } from './host-tree-removal'
import { CLIENT_REMOVAL_HOME } from './worktree-removal-home-guard'
import {
  failedWorktreeRemovals,
  persistWorktreeRemovalRecords,
  worktreeCheckoutExists
} from './worktree-removal-table'
import {
  assertWorktreeDoesNotContainRegisteredWorktree,
  canSafelyRemoveOrphanedWorktreeDirectory
} from './worktree-removal-safety'

/**
 * Whether a checkout path Git no longer registers still holds the removed checkout's own leftover:
 * no `.git` (Git deleted it first), or a `.git` file naming the admin entry Git removed. Any other
 * `.git` is a different checkout created at the path since.
 */
export async function isUnregisteredRemovalLeftover(
  repoPath: string,
  worktreePath: string
): Promise<boolean> {
  try {
    await lstat(join(worktreePath, '.git'))
  } catch (error) {
    return getErrorCode(error) === 'ENOENT'
  }
  return canSafelyRemoveOrphanedWorktreeDirectory(worktreePath, repoPath, CLIENT_REMOVAL_HOME)
}

/** The refusal when the path no longer holds the removed checkout's own leftover. */
export function differentCheckoutAtPathError(worktreePath: string): Error {
  return new Error(
    `A different checkout is now at ${worktreePath}; Quirky left it in place. Delete it again to remove it.`
  )
}

/** Whether Git registers a checkout at the recorded path now. */
export async function isCheckoutRegistered(record: {
  repoPath: string
  worktreePath: string
}): Promise<boolean> {
  return (await listWorktreesStrict(record.repoPath)).some((worktree) =>
    areWorktreePathsEqual(worktree.path, record.worktreePath)
  )
}

/**
 * The refusal for a folder Git no longer registers that a delete cannot prove is its own leftover:
 * the user removes the folder, and the listing drops the workspace once it is gone.
 */
export function unregisteredFolderRefusal(worktreePath: string): Error {
  return new Error(
    `${worktreePath} is no longer a Git worktree, so its folder was left on disk. Delete the folder yourself to finish removing this workspace.`
  )
}

/**
 * Refuses while anything is at a checkout path Git no longer registers, naming first any worktree
 * in `registeredWorktrees` inside it.
 */
export async function assertUnregisteredCheckoutGone(
  worktreePath: string,
  registeredWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[] = []
): Promise<void> {
  if (await worktreeCheckoutExists(worktreePath)) {
    // Why first: removing the folder, as the refusal asks, would delete that worktree's files too.
    assertWorktreeDoesNotContainRegisteredWorktree(worktreePath, registeredWorktrees)
    throw unregisteredFolderRefusal(worktreePath)
  }
}

/**
 * Identity of the directory at `path` (device, inode, birth time), so a folder put in its place
 * later never matches; undefined when no directory is there.
 */
export async function directoryIdentity(path: string): Promise<string | undefined> {
  try {
    const stat = await lstat(path)
    return stat.isDirectory() ? `${stat.dev}:${stat.ino}:${stat.birthtimeMs}` : undefined
  } catch {
    return undefined
  }
}

/** A failed delete's leftover folder that could not be deleted; the folder is still that leftover. */
export class RemovalLeftoverInUseError extends Error {}

/**
 * Refuses while anything is at a checkout path Git no longer registers other than `leftover`, the
 * folder a failed delete left, naming first any worktree in `registeredWorktrees` inside it.
 */
export async function assertOnlyRemovalLeftoverAtPath(
  record: { repoPath: string; worktreePath: string },
  leftover: string | undefined,
  registeredWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[]
): Promise<void> {
  if (!(await worktreeCheckoutExists(record.worktreePath))) {
    return
  }
  assertWorktreeDoesNotContainRegisteredWorktree(record.worktreePath, registeredWorktrees)
  if (
    !leftover ||
    (await directoryIdentity(record.worktreePath)) !== leftover ||
    !(await isUnregisteredRemovalLeftover(record.repoPath, record.worktreePath))
  ) {
    throw unregisteredFolderRefusal(record.worktreePath)
  }
}

/**
 * Deletes `leftover`, the folder a failed delete left at a path Git no longer registers, after
 * checking again that it is still that folder. One attempt: when something keeps writing there,
 * the error names the processes working in it instead of racing them.
 */
export async function removeUnregisteredRemovalLeftover(
  record: { repoPath: string; worktreePath: string },
  leftover: string,
  registeredWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[]
): Promise<void> {
  await assertOnlyRemovalLeftoverAtPath(record, leftover, registeredWorktrees)
  if (!(await worktreeCheckoutExists(record.worktreePath))) {
    return
  }
  try {
    await removeHostTree(record.worktreePath)
  } catch (error) {
    const reason = getErrorCode(error) ?? (error instanceof Error ? error.message : String(error))
    throw new RemovalLeftoverInUseError(
      `Could not delete the folder left at ${record.worktreePath} (${reason}).${await stopProcessesHint(record.worktreePath)}`
    )
  }
}

/** Names the processes working in `folder`, for an error the user fixes by stopping them. */
export async function stopProcessesHint(folder: string): Promise<string> {
  const holders = await describeProcessesWorkingIn(folder)
  return holders.length > 0
    ? ` Still running in it: ${holders.join(', ')}. Stop it, then delete again.`
    : ''
}

/**
 * Delete's choice for a workspace whose earlier delete failed, from Git's listing taken now: a
 * checkout Git registers at the path again is the normal delete's, so the failed record is dropped;
 * a folder Git does not register is refused, the record kept, unless it is the very folder the
 * failed delete left; then, or with the folder gone, `retry` runs or joins the recorded removal to
 * finish the rest, that folder included. True then.
 */
export async function retryFailedRemovalUnlessRegistered(
  worktreeId: string,
  worktreePath: string,
  registeredWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[],
  retry: () => Promise<RemoveWorktreeResult> | undefined
): Promise<boolean> {
  if (registeredWorktrees.some((worktree) => areWorktreePathsEqual(worktree.path, worktreePath))) {
    if (failedWorktreeRemovals.delete(worktreeId)) {
      void persistWorktreeRemovalRecords()
    }
    return false
  }
  const failed = failedWorktreeRemovals.get(worktreeId)
  if (failed) {
    await assertOnlyRemovalLeftoverAtPath(failed, failed.failure?.leftover, registeredWorktrees)
  }
  return retry() !== undefined
}
