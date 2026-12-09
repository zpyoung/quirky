import { randomUUID } from 'node:crypto'
import { lstat, rename, rm, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { throwIfSignalAborted, waitForPromiseWithSignal } from '../../shared/abort-signal-reason'
import { isMissingGitAdminEntry, readGitAdminFile } from '../../shared/git-common-directory'
import {
  doesLinkedWorktreeAdminMatchPath,
  findLinkedWorktreeGitDirectory
} from '../../shared/git-worktree-admin'
import { SUBMODULE_REMOVAL_REFUSAL } from '../../shared/worktree/removal'
import { isWorktreePathMissing } from '../worktree-removal-safety'
import { listWorktreesStrict } from './worktree-listing'
import { areWorktreePathsEqual } from './worktree-path-comparison'
import type { GitWorktreeExecOptions } from './worktree-operation-options'
import { bumpWorktreeScanGeneration } from './worktree-scan-cache'
import { invalidateSparseCheckoutState } from './worktree-sparse-checkout-cache'

export class MissingCheckoutReappearedError extends Error {
  constructor(worktreePath: string) {
    super(`Worktree path appeared during deletion: ${worktreePath}. Retry deletion.`)
    this.name = 'MissingCheckoutReappearedError'
  }
}

async function assertWorktreeAdminUnlocked(adminDir: string, signal?: AbortSignal): Promise<void> {
  const lockedPath = join(adminDir, 'locked')
  try {
    await waitForPromiseWithSignal(lstat(lockedPath), signal)
  } catch (error) {
    if (isMissingGitAdminEntry(error)) {
      return
    }
    throw error
  }
  const reason = (await readGitAdminFile(lockedPath, signal).catch(() => null))?.trim()
  throw new Error(
    reason
      ? `cannot remove a locked working tree, lock reason: ${reason}`
      : 'cannot remove a locked working tree'
  )
}

async function assertWorktreeAdminHasNoSubmodules(
  adminDir: string,
  signal?: AbortSignal
): Promise<void> {
  try {
    await waitForPromiseWithSignal(lstat(join(adminDir, 'modules')), signal)
  } catch (error) {
    if (isMissingGitAdminEntry(error)) {
      return
    }
    throw error
  }
  throw new Error(SUBMODULE_REMOVAL_REFUSAL)
}

async function verifyRegistrationRemovedFromGit(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<void> {
  const listed = await listWorktreesStrict(repoPath, options)
  if (listed.some((row) => areWorktreePathsEqual(row.path, worktreePath))) {
    throw new Error(`Git still reports the worktree registration after cleanup: ${worktreePath}`)
  }
}

/**
 * Unregisters one worktree whose checkout is already gone by deleting only its admin directory.
 * Never touches files at `worktreePath`, never prunes other worktrees, and refuses a locked entry,
 * an entry with submodule repositories, or a checkout that reappeared.
 */
export async function removeMissingWorktreeRegistration(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions = {}
): Promise<void> {
  const adminOptions = options.signal ? { signal: options.signal } : {}
  const adminDir = await findLinkedWorktreeGitDirectory(repoPath, worktreePath, adminOptions)
  if (adminDir) {
    await assertWorktreeAdminUnlocked(adminDir, options.signal)
    const assertPathStillMissing = async (): Promise<void> => {
      if (!(await isWorktreePathMissing(worktreePath))) {
        throw new MissingCheckoutReappearedError(worktreePath)
      }
    }
    await assertPathStillMissing()
    if (!(await doesLinkedWorktreeAdminMatchPath(adminDir, worktreePath, adminOptions))) {
      throw new Error(
        `Worktree registration changed during deletion: ${worktreePath}. Retry deletion.`
      )
    }
    await assertWorktreeAdminHasNoSubmodules(adminDir, options.signal)
    throwIfSignalAborted(options.signal)

    const worktreesAdminParent = dirname(adminDir)
    // staged outside worktrees/ so Git stops listing it while the private copy is re-verified
    const stagedDir = join(
      dirname(worktreesAdminParent),
      `.quirky-pruning-worktree-${randomUUID()}`
    )
    let staged = true
    try {
      await rename(adminDir, stagedDir)
    } catch (error) {
      if (!isMissingGitAdminEntry(error)) {
        throw error
      }
      staged = false
    }
    if (staged) {
      try {
        await assertPathStillMissing()
        if (
          !(await doesLinkedWorktreeAdminMatchPath(stagedDir, worktreePath, adminOptions, adminDir))
        ) {
          throw new Error(
            `Worktree registration changed during deletion: ${worktreePath}. Retry deletion.`
          )
        }
        await assertWorktreeAdminUnlocked(stagedDir, options.signal)
        await assertWorktreeAdminHasNoSubmodules(stagedDir, options.signal)
      } catch (error) {
        // a concurrent checkout, repair, lock, or submodule appeared: put the admin entry back untouched
        await rename(stagedDir, adminDir).catch(() => {})
        throw error
      }
      await rm(stagedDir, { recursive: true, force: true })
      await rmdir(worktreesAdminParent).catch(() => {})
      invalidateSparseCheckoutState(repoPath, worktreePath)
      bumpWorktreeScanGeneration(repoPath)
    }
  }
  await verifyRegistrationRemovedFromGit(repoPath, worktreePath, options)
}
