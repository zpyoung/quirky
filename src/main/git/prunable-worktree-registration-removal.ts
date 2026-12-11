import { lstat, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { throwIfSignalAborted, waitForPromiseWithSignal } from '../../shared/abort-signal-reason'
import { findLinkedWorktreeGitDirectory } from '../../shared/git-worktree-admin'
import {
  isLockedWorktreeRemovalError,
  isSubmoduleWorktreeRemovalRefusal
} from '../../shared/worktree/removal'
import { differentCheckoutAtPathError } from '../worktree-removal-leftover'
import {
  directoryIdentity,
  WorktreeCheckoutChangedError,
  type WorktreeCheckoutIdentity
} from '../worktree-checkout-identity'
import { isWorktreePathMissing } from '../worktree-removal-safety'
import {
  assertWorktreeAdminHasNoSubmodules,
  assertWorktreeAdminUnlocked,
  stageAndDisposeLinkedWorktreeAdminDir,
  verifyRegistrationRemovedFromGit
} from './missing-worktree-registration-removal'
import { getErrorCode, type GitWorktreeExecOptions } from './worktree-operation-options'

const RMDIR_REMAINS_CODES = new Set(['ENOTEMPTY', 'EEXIST', 'EACCES', 'EPERM', 'EBUSY'])

type EmptyDirectoryRemoval = 'absent' | 'removed' | 'not-directory' | 'remains'

export type PrunableWorktreeRemovalOutcome =
  | 'removed'
  | 'unregistered'
  | 'has-marker'
  | 'directory-remains'

/** Malformed worktree registrations ending in `.git` keep their repair/prune refusal. */
function isGitFileWorktreePath(worktreePath: string): boolean {
  return worktreePath.split(/[\\/]/).at(-1) === '.git'
}

async function isMarkerAbsent(worktreePath: string): Promise<boolean> {
  try {
    await lstat(join(worktreePath, '.git'))
    return false
  } catch (error) {
    const code = getErrorCode(error)
    return code === 'ENOENT' || code === 'ENOTDIR'
  }
}

/** Removes only an empty real directory; anything else is left untouched on disk. */
async function tryRemoveEmptyDirectory(
  worktreePath: string,
  signal?: AbortSignal
): Promise<EmptyDirectoryRemoval> {
  throwIfSignalAborted(signal)
  let entry
  try {
    entry = await waitForPromiseWithSignal(lstat(worktreePath), signal)
  } catch (error) {
    const code = getErrorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return 'absent'
    }
    throw error
  }
  if (!entry.isDirectory() || entry.isSymbolicLink()) {
    return 'not-directory'
  }
  try {
    await rmdir(worktreePath)
    return 'removed'
  } catch (error) {
    const code = getErrorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return 'absent'
    }
    if (code && RMDIR_REMAINS_CODES.has(code)) {
      return 'remains'
    }
    throw error
  }
}

/**
 * Unregisters one dead worktree whose `.git` link is gone, so `git worktree remove` cannot
 * validate it. Removes an empty directory, leaves any non-empty or unverified folder untouched,
 * keeps submodule stores unless forced, and removes only this worktree's admin directory.
 */
export async function removePrunableWorktreeRegistration(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions & {
    force?: boolean
    requireDirectoryRemoved?: boolean
    checkoutIdentity?: WorktreeCheckoutIdentity
  } = {}
): Promise<PrunableWorktreeRemovalOutcome> {
  if (isGitFileWorktreePath(worktreePath)) {
    return 'has-marker'
  }
  const adminOptions = options.signal ? { signal: options.signal } : {}
  const adminDir = await findLinkedWorktreeGitDirectory(repoPath, worktreePath, adminOptions)
  if (!adminDir) {
    return 'unregistered'
  }
  await assertWorktreeAdminUnlocked(adminDir, options.signal)
  await assertWorktreeAdminHasNoSubmodules(adminDir, options.force === true, options.signal)
  if (!(await isMarkerAbsent(worktreePath))) {
    return 'has-marker'
  }
  const expected = options.checkoutIdentity
  const adminIdentity = expected && (await directoryIdentity(adminDir))
  if (
    expected &&
    (!adminIdentity ||
      (expected.marker !== null && adminIdentity !== expected.gitdir) ||
      (await directoryIdentity(worktreePath)) !== expected.directory)
  ) {
    throw new WorktreeCheckoutChangedError(worktreePath)
  }
  const directoryState = await tryRemoveEmptyDirectory(worktreePath, options.signal)
  if (
    options.requireDirectoryRemoved &&
    directoryState !== 'absent' &&
    directoryState !== 'removed'
  ) {
    return 'directory-remains'
  }
  const assertMarkerStillAbsent = async (): Promise<void> => {
    if (!(await isMarkerAbsent(worktreePath))) {
      throw new Error(`Worktree path appeared during deletion: ${worktreePath}. Retry deletion.`)
    }
    if (
      expected &&
      !(directoryState === 'remains'
        ? (await directoryIdentity(worktreePath)) === expected.directory
        : await isWorktreePathMissing(worktreePath))
    ) {
      throw new WorktreeCheckoutChangedError(worktreePath)
    }
  }
  await stageAndDisposeLinkedWorktreeAdminDir({
    repoPath,
    worktreePath,
    adminDir,
    expectedAdminIdentity: adminIdentity,
    options,
    force: options.force === true,
    verifyBeforeStage: assertMarkerStillAbsent,
    verifyAfterStage: assertMarkerStillAbsent
  })
  await verifyRegistrationRemovedFromGit(repoPath, worktreePath, options)
  return 'removed'
}

/** A checkout folder still on disk whose `.git` link is gone. */
export async function isCheckoutMissingGitLink(worktreePath: string): Promise<boolean> {
  try {
    await lstat(worktreePath)
  } catch {
    return false
  }
  return isMarkerAbsent(worktreePath)
}

function shouldRethrowFallbackError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return true
  }
  const message = error instanceof Error ? error.message : String(error)
  return isLockedWorktreeRemovalError(message) || isSubmoduleWorktreeRemovalRefusal(message)
}

/**
 * Recovers a `git worktree remove` validation failure for a dead checkout (folder present, `.git`
 * gone). True when the registration was removed; a different checkout at the path is refused.
 */
export async function tryRecoverMissingGitLinkRemovalError(args: {
  repoPath: string
  targetPath: string
  options: GitWorktreeExecOptions & { force?: boolean; checkoutIdentity?: WorktreeCheckoutIdentity }
}): Promise<boolean> {
  const { repoPath, targetPath, options } = args
  if (options.signal?.aborted || isGitFileWorktreePath(targetPath)) {
    return false
  }
  try {
    if (await isCheckoutMissingGitLink(targetPath)) {
      const outcome = await removePrunableWorktreeRegistration(repoPath, targetPath, options)
      if (outcome === 'removed') {
        return true
      }
      if (outcome === 'has-marker') {
        throw differentCheckoutAtPathError(targetPath)
      }
    }
  } catch (fallbackError) {
    if (
      fallbackError instanceof WorktreeCheckoutChangedError ||
      shouldRethrowFallbackError(fallbackError, options.signal)
    ) {
      throw fallbackError
    }
    console.warn(
      `[git] dead worktree registration fallback failed for ${targetPath}`,
      fallbackError
    )
  }
  return false
}
