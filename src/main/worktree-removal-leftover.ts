import { lstat, mkdir, rename, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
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
  directoryIdentity,
  readWorktreeCheckoutIdentity,
  WorktreeCheckoutChangedError,
  type WorktreeCheckoutIdentity
} from './worktree-checkout-identity'
import type { WorktreeRemovalRecord } from './worktree-removal-records'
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
  return new WorktreeCheckoutChangedError(worktreePath)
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

/** A failed delete's leftover folder that could not be deleted; the folder is still that leftover. */
export class RemovalLeftoverInUseError extends Error {}

function stagedRemovalDirectory(
  record: Pick<WorktreeRemovalRecord, 'worktreePath' | 'stagingId'>
): string | undefined {
  return record.stagingId
    ? join(dirname(record.worktreePath), `.quirky-removal-${record.stagingId}`)
    : undefined
}

export async function hasStagedRemovalLeftover(record: WorktreeRemovalRecord): Promise<boolean> {
  const staging = stagedRemovalDirectory(record)
  const expected = record.checkoutIdentity?.directory
  return Boolean(
    staging &&
    expected &&
    (await directoryIdentity(staging).catch(() => undefined)) &&
    (await directoryIdentity(join(staging, 'checkout')).catch(() => undefined)) === expected
  )
}

/**
 * Refuses while anything is at a checkout path Git no longer registers other than `leftover`, the
 * folder a failed delete left, naming first any worktree in `registeredWorktrees` inside it.
 */
export async function assertOnlyRemovalLeftoverAtPath(
  record: { repoPath: string; worktreePath: string; checkoutIdentity?: WorktreeCheckoutIdentity },
  leftover: string | undefined,
  registeredWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[]
): Promise<void> {
  if (!(await worktreeCheckoutExists(record.worktreePath))) {
    return
  }
  if (registeredWorktrees.some(({ path }) => areWorktreePathsEqual(path, record.worktreePath))) {
    throw differentCheckoutAtPathError(record.worktreePath)
  }
  assertWorktreeDoesNotContainRegisteredWorktree(record.worktreePath, registeredWorktrees)
  if (
    !leftover ||
    !(await isSameRemovalLeftover(record.worktreePath, record, leftover)) ||
    !(await isUnregisteredRemovalLeftover(record.repoPath, record.worktreePath))
  ) {
    throw unregisteredFolderRefusal(record.worktreePath)
  }
}

async function isSameRemovalLeftover(
  path: string,
  record: { worktreePath: string; checkoutIdentity?: WorktreeCheckoutIdentity },
  leftover: string
): Promise<boolean> {
  const current = await readWorktreeCheckoutIdentity(path, record.worktreePath).catch(
    (error: unknown) => {
      if (error instanceof WorktreeCheckoutChangedError) {
        return undefined
      }
      throw error
    }
  )
  // Git can remove the marker and admin directory, but cannot replace either with another one.
  return (
    current?.directory === leftover &&
    (current.marker === null ||
      (current.marker === record.checkoutIdentity?.marker && current.gitdir === undefined))
  )
}

/**
 * Deletes `leftover`, the folder a failed delete left at a path Git no longer registers, after
 * checking again that it is still that folder. One attempt: when something keeps writing there,
 * the error names the processes working in it instead of racing them.
 */
export async function removeUnregisteredRemovalLeftover(
  record: Pick<
    WorktreeRemovalRecord,
    'repoPath' | 'worktreePath' | 'stagingId' | 'checkoutIdentity'
  >,
  leftover: string,
  registeredWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[],
  assertOwnerAndHolds: () => void
): Promise<void> {
  await assertOnlyRemovalLeftoverAtPath(record, leftover, registeredWorktrees)
  const staging = stagedRemovalDirectory(record)
  if (!staging) {
    throw new Error('The interrupted workspace removal has no staging location. Review and retry.')
  }
  const staged = join(staging, 'checkout')
  if (!(await worktreeCheckoutExists(staged))) {
    if (!(await worktreeCheckoutExists(record.worktreePath))) {
      await rmdir(staging).catch(() => {})
      return
    }
    await mkdir(staging, { mode: 0o700 }).catch(async (error: unknown) => {
      if (getErrorCode(error) !== 'EEXIST' || !(await directoryIdentity(staging))) {
        throw error
      }
    })
    await assertOnlyRemovalLeftoverAtPath(record, leftover, registeredWorktrees)
    assertOwnerAndHolds()
    await rename(record.worktreePath, staged)
  }
  if (!(await directoryIdentity(staging))) {
    throw new WorktreeCheckoutChangedError(staging)
  }
  const refreshed = await listWorktreesStrict(record.repoPath, { skipSparseDetection: true })
  assertWorktreeDoesNotContainRegisteredWorktree(staged, refreshed)
  assertWorktreeDoesNotContainRegisteredWorktree(record.worktreePath, refreshed)
  if (
    refreshed.some(({ path }) => areWorktreePathsEqual(path, staged)) ||
    !(await isSameRemovalLeftover(staged, record, leftover))
  ) {
    throw new Error(`Workspace changed during deletion. Its files were kept at ${staged}.`)
  }
  assertOwnerAndHolds()
  try {
    await removeHostTree(staged)
  } catch (error) {
    const reason = getErrorCode(error) ?? (error instanceof Error ? error.message : String(error))
    throw new RemovalLeftoverInUseError(
      `Could not delete the folder left at ${staged} (${reason}).${await stopProcessesHint(staged)}`
    )
  }
  await rmdir(staging).catch(() => {})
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
