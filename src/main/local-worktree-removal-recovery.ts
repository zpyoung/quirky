import type { RemoveWorktreeResult } from '../shared/worktree/create-types'
import type { GitWorktreeInfo } from '../shared/worktree/types'
import { assertWorktreeUnlockedForRemoval } from '../shared/worktree/removal'
import { areWorktreePathsEqual } from './git/worktree-path-comparison'
import { formatWorktreeRemovalError, isOrphanedWorktreeError } from './ipc/worktree-logic'
import { listWorktreesStrict, type GitWorktreeExecOptions } from './git/worktree'
import { normalizeLocalBranchRef } from './git/worktree-operation-options'
import { parseWslPath } from './wsl'
import type { WorktreeCheckoutIdentity } from './worktree-checkout-identity'
import { assertOnlyRemovalLeftoverAtPath } from './worktree-removal-leftover'
import {
  deleteBranchOfUnregisteredWorktree,
  removeMissingWorktreeRegistration
} from './git/worktree-removal'
import { removeLocalWorktreePath } from './local-worktree-filesystem'
import {
  assertWorktreeDoesNotContainRegisteredWorktree,
  isWorktreePathMissing
} from './worktree-removal-safety'

type LocalPartialRemovalRecoveryArgs = {
  error: unknown
  force: boolean
  canonicalWorktreePath: string
  repoPath: string
  localWorktreeGitOptions: GitWorktreeExecOptions
  registeredWorktree: Pick<GitWorktreeInfo, 'branch' | 'head' | 'locked' | 'lockReason'>
  checkoutIdentity?: WorktreeCheckoutIdentity
  deleteBranch: boolean
  closeWatcher: (worktreePath: string) => Promise<void>
}

type StaleLocalWorktreeRegistrationArgs = Omit<
  LocalPartialRemovalRecoveryArgs,
  'error' | 'force' | 'closeWatcher'
>

function preservedBranchResult(
  registeredWorktree: Pick<GitWorktreeInfo, 'branch' | 'head'>,
  deleteBranch: boolean
): RemoveWorktreeResult {
  const branchName = normalizeLocalBranchRef(registeredWorktree.branch)
  if (!branchName) {
    return { branchDeleted: false, branchDeleteOutcome: 'detached' }
  }
  if (!deleteBranch) {
    return { branchDeleted: false, branchDeleteOutcome: 'skipped' }
  }
  return {
    branchDeleted: false,
    branchDeleteOutcome: 'preserved',
    ...(registeredWorktree.head
      ? { preservedBranch: { branchName, head: registeredWorktree.head } }
      : {})
  }
}

function staleRegistrationRecoveryError(error: unknown, canonicalWorktreePath: string): Error {
  return new Error(
    `${formatWorktreeRemovalError(
      error,
      canonicalWorktreePath,
      true
    )} Git still has stale worktree registration. Retry deletion after resolving the Git registration error.`
  )
}

async function verifyGitWorktreeRegistrationRemoved(
  repoPath: string,
  localWorktreeGitOptions: GitWorktreeExecOptions,
  canonicalWorktreePath: string
): Promise<void> {
  try {
    const remainingWorktrees = await listWorktreesStrict(repoPath, {
      ...localWorktreeGitOptions,
      skipSparseDetection: true
    })
    if (
      remainingWorktrees.some((worktree) =>
        areWorktreePathsEqual(worktree.path, canonicalWorktreePath)
      )
    ) {
      throw new Error('Git still reports the worktree registration after cleanup.')
    }
  } catch (error) {
    throw staleRegistrationRecoveryError(error, canonicalWorktreePath)
  }
}

export function staleExistingWorktreeGuidance(worktreePath: string): string {
  return `Worktree at ${worktreePath} still exists on disk without a valid .git link. Run 'git worktree repair', or 'git worktree prune' if the folder is no longer a worktree.`
}

export async function removeStaleLocalWorktreeRegistration(
  args: StaleLocalWorktreeRegistrationArgs
): Promise<RemoveWorktreeResult> {
  assertWorktreeUnlockedForRemoval(args.registeredWorktree)
  if (!(await isWorktreePathMissing(args.canonicalWorktreePath))) {
    throw new Error(staleExistingWorktreeGuidance(args.canonicalWorktreePath))
  }

  let result: RemoveWorktreeResult | undefined
  let removalError: unknown
  try {
    await removeMissingWorktreeRegistration(
      args.repoPath,
      args.canonicalWorktreePath,
      args.localWorktreeGitOptions
    )
    result = preservedBranchResult(args.registeredWorktree, args.deleteBranch)
  } catch (error) {
    removalError = error
  }

  // the targeted removal respects locks taken after listing, so verify the row is gone
  try {
    await verifyGitWorktreeRegistrationRemoved(
      args.repoPath,
      args.localWorktreeGitOptions,
      args.canonicalWorktreePath
    )
  } catch (verificationError) {
    throw removalError
      ? staleRegistrationRecoveryError(removalError, args.canonicalWorktreePath)
      : verificationError
  }
  // Why: if Git detached the row before reporting its filesystem error, keep
  // the branch rather than guessing whether the normal branch cleanup ran.
  return result ?? preservedBranchResult(args.registeredWorktree, args.deleteBranch)
}

export async function recoverPartialLocalWorktreeRemoval(
  args: LocalPartialRemovalRecoveryArgs
): Promise<RemoveWorktreeResult | undefined> {
  // Why: recovery can recursively delete the remaining directory, so a Git
  // lock must reject the attempt before classification or any side effects.
  assertWorktreeUnlockedForRemoval(args.registeredWorktree)

  const worktrees = await listWorktreesForPartialRemoval(args)
  if (!worktrees) {
    return undefined
  }

  // Git deregisters before its recursive delete, so a missing row proves removal started.
  // The watcher must close first: recovery recursively deletes what Git left behind.
  await args.closeWatcher(args.canonicalWorktreePath)
  try {
    if (!args.localWorktreeGitOptions.wslDistro && !parseWslPath(args.canonicalWorktreePath)) {
      // Refresh after closing the watcher: both a nested checkout and a restored checkout can appear while it drains.
      await assertOnlyRemovalLeftoverAtPath(
        {
          repoPath: args.repoPath,
          worktreePath: args.canonicalWorktreePath,
          checkoutIdentity: args.checkoutIdentity
        },
        args.checkoutIdentity?.directory,
        args.checkoutIdentity
          ? await listWorktreesStrict(args.repoPath, {
              ...args.localWorktreeGitOptions,
              skipSparseDetection: true
            })
          : worktrees
      )
    }
    await removeLocalWorktreePath(args.canonicalWorktreePath, args.localWorktreeGitOptions)
  } catch (error) {
    throw new Error(formatWorktreeRemovalError(error, args.canonicalWorktreePath, args.force))
  }
  const { branch, head } = args.registeredWorktree
  const branchName = normalizeLocalBranchRef(branch)
  // same merge-proof policy as a normal delete: merged branches go, unmerged ones are preserved
  return deleteBranchOfUnregisteredWorktree(
    args.repoPath,
    args.canonicalWorktreePath,
    branchName ? { name: branchName, head } : null,
    { ...args.localWorktreeGitOptions, deleteBranch: args.deleteBranch }
  )
}

async function listWorktreesForPartialRemoval(
  args: LocalPartialRemovalRecoveryArgs
): Promise<GitWorktreeInfo[] | undefined> {
  // English orphan errors mean Git refused before deleting; the proven-orphan cleanup owns those.
  if (
    typeof args.error !== 'object' ||
    args.error === null ||
    isOrphanedWorktreeError(args.error)
  ) {
    return undefined
  }

  let worktrees: GitWorktreeInfo[]
  try {
    worktrees = await listWorktreesStrict(args.repoPath, {
      ...args.localWorktreeGitOptions,
      skipSparseDetection: true
    })
  } catch {
    return undefined
  }
  // Localized error text cannot prove removal started; require the Git row to be absent.
  if (
    worktrees.some((worktree) => areWorktreePathsEqual(worktree.path, args.canonicalWorktreePath))
  ) {
    return undefined
  }
  // a worktree registered inside the checkout during Git's delete must not be removed with it
  assertWorktreeDoesNotContainRegisteredWorktree(args.canonicalWorktreePath, worktrees)
  return worktrees
}
