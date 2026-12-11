import { createHash } from 'node:crypto'
import type { GitWorktreeInfo } from '../../shared/worktree/types'
import { assertWorktreeCleanForRemoval } from '../git/worktree'
import { DirtyWorktreeRemovalError } from '../git/worktree-removal-preflight'
import { formatWorktreeRemovalError, isOrphanCompatiblePreflightError } from '../ipc/worktree-logic'
import { findExistingWorktreeSymlinkPaths } from '../ipc/worktree-symlinks'
import type { LocalProjectWorktreeGitOptions } from '../project-runtime-git-options'
import type { RuntimeWorktreeRemovalTarget } from './runtime-worktree-selection'
import type { WorktreeCheckoutIdentity } from '../worktree-checkout-identity'

type ReviewedMobileCheckout = {
  identity: WorktreeCheckoutIdentity
  repoPath: string
  repoAddedAt: number
}

export type MobileWorktreeRemovalReview = {
  approvedFingerprint?: string
  archiveHookRan?: boolean
  approvedCheckout?: ReviewedMobileCheckout
}

export class MobileWorktreeDirtyError extends Error {
  constructor(
    readonly dirtyStatus: string,
    readonly fingerprint: string,
    readonly archiveHookRan: boolean,
    readonly checkout: ReviewedMobileCheckout | undefined
  ) {
    super('This workspace has uncommitted or untracked files.')
  }
}

function confirmReviewedDirtyWorktree({
  target,
  worktree,
  dirtyStatus,
  review,
  archiveHookRan,
  checkout
}: {
  target: RuntimeWorktreeRemovalTarget
  worktree: GitWorktreeInfo
  dirtyStatus: string
  review: MobileWorktreeRemovalReview
  archiveHookRan: boolean
  checkout: ReviewedMobileCheckout | undefined
}): true {
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([target.id, worktree.path, worktree.head, worktree.branch, dirtyStatus]))
    .digest('hex')
  if (review.approvedFingerprint === fingerprint) {
    return true
  }
  throw new MobileWorktreeDirtyError(dirtyStatus, fingerprint, archiveHookRan, checkout)
}

export async function preflightRegisteredWorktreeRemoval(
  args: {
    target: RuntimeWorktreeRemovalTarget
    localOptions: LocalProjectWorktreeGitOptions | undefined
    markerMissing: boolean
    linkedPaths: readonly string[]
    force: boolean
    checkout?: ReviewedMobileCheckout
    mobileReview?: MobileWorktreeRemovalReview
  },
  worktree: GitWorktreeInfo,
  archiveHookRan = false
): Promise<boolean> {
  const { target, localOptions, linkedPaths, markerMissing, mobileReview } = args
  const force = !mobileReview && args.force
  if (markerMissing) {
    return force
  }
  const ignoredUntrackedPaths = force
    ? []
    : await findExistingWorktreeSymlinkPaths(worktree.path, linkedPaths)
  try {
    await (localOptions || ignoredUntrackedPaths.length > 0
      ? assertWorktreeCleanForRemoval(worktree.path, force, {
          ...localOptions,
          ...(ignoredUntrackedPaths.length > 0 ? { ignoredUntrackedPaths } : {})
        })
      : assertWorktreeCleanForRemoval(worktree.path, force))
  } catch (error) {
    if (mobileReview && error instanceof DirtyWorktreeRemovalError) {
      return confirmReviewedDirtyWorktree({
        checkout: args.checkout,
        target,
        worktree,
        dirtyStatus: error.stdout,
        review: mobileReview,
        archiveHookRan
      })
    }
    if (mobileReview || !isOrphanCompatiblePreflightError(error)) {
      throw new Error(formatWorktreeRemovalError(error, worktree.path, force))
    }
  }
  return force
}
