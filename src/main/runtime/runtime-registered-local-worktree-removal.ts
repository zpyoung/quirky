import type { GitPushTarget, GitWorktreeInfo } from '../../shared/worktree/types'
import type { RemoveWorktreeResult } from '../../shared/worktree/create-types'
import type {
  ArchiveHookOverride,
  ArchiveHookSkipped
} from '../../shared/worktree/archive-hook-removal-gate'
import { gateWorktreeRemovalOnArchiveHook } from '../worktree-archive-hook-gate'
import type { Repo } from '../../shared/repo-types'
import { assertWorktreeUnlockedForRemoval } from '../../shared/worktree/removal'
import type { LocalProjectWorktreeGitOptions } from '../project-runtime-git-options'
import { removeMissingWorktreeRegistration } from '../git/worktree-removal'
import { isCheckoutMissingGitLink } from '../git/prunable-worktree-registration-removal'
import { listWorktreesStrict, removeWorktree } from '../git/worktree'
import { getWorktreeSharedLinkPaths } from '../git/worktree-shared-directories'
import { runHook, getEffectiveHooks, runResolvedHook } from '../hooks'
import { archiveCommandReview, captureApprovedArchive } from '../archive-hook-approval'
import { removeWorktreeLinkedPaths } from '../ipc/worktree-symlinks'
import { cleanupUnusedWorktreePushTargetRemote } from '../ipc/worktree-remote'
import { runWorktreeChangeInvalidators } from '../ipc/worktree-change-invalidators'
import { formatWorktreeRemovalError, isOrphanedWorktreeError } from '../ipc/worktree-logic'
import { cleanupLocalOrphanedWorktreeDirectory } from '../local-orphaned-worktree-cleanup'
import { recoverPartialLocalWorktreeRemoval } from '../local-worktree-removal-recovery'
import { findRegisteredDeletableWorktree } from '../worktree-removal-safety'
import { CLIENT_REMOVAL_HOME } from '../worktree-removal-home-guard'
import type { RuntimeStore } from './runtime-store-contract'
import type { RuntimeWorktreeRemovalTarget } from './runtime-worktree-selection'
import {
  preflightRegisteredWorktreeRemoval,
  type MobileWorktreeRemovalReview
} from './runtime-mobile-worktree-removal'
import {
  removesInBackground,
  startBackgroundWorktreeRemoval,
  waitForPendingWorktreeRemoval
} from '../worktree-background-removal'
import {
  finishAlreadyRemovedLocalWorktree,
  isWorktreeRemovedByArchiveHook
} from '../already-removed-local-worktree'
import {
  assertWorktreeCheckoutIdentity,
  readWorktreeCheckoutIdentity,
  WorktreeCheckoutChangedError,
  type WorktreeCheckoutIdentity
} from '../worktree-checkout-identity'
import { assertWorkspaceNotHeldForRemoval } from '../workspace-cleanup-holds'
import { runSerializedWorktreeRemovalAcceptance } from '../worktree-removal-acceptance-queue'

/** Runs after the previous same-repo removal was accepted; see runSerializedWorktreeRemovalAcceptance. */
export function removeRuntimeRegisteredLocalWorktree(
  args: Parameters<typeof acceptRuntimeRegisteredLocalWorktreeRemoval>[0]
): Promise<RemoveWorktreeResult & { warning?: string }> {
  return runSerializedWorktreeRemovalAcceptance(args.repo.path, async () => {
    // Another client's removal may have been accepted during the wait.
    if (waitForPendingWorktreeRemoval(args.target.id)) {
      if (args.assertReviewCurrent) {
        throw new Error(`Worktree deletion already in progress: ${args.target.id}`)
      }
      return { removing: true }
    }
    return acceptRuntimeRegisteredLocalWorktreeRemoval(args)
  })
}

async function acceptRuntimeRegisteredLocalWorktreeRemoval(args: {
  repo: Repo
  target: RuntimeWorktreeRemovalTarget
  registeredWorktree: GitWorktreeInfo
  removedPushTarget: GitPushTarget | undefined
  store: RuntimeStore
  localOptions: LocalProjectWorktreeGitOptions
  hasLocalOptions: boolean
  force: boolean
  mobileRemovalReview?: MobileWorktreeRemovalReview
  assertReviewCurrent?: () => Promise<void>
  runHooks: boolean
  approvedArchiveHash?: string
  requireArchiveApproval?: boolean
  /** Explicit waiver for a FAILED archive hook. Never implied by `force` — see #19334. */
  allowFailedArchiveHook: boolean
  allowUnverifiedPtyStop: boolean
  deleteBranch: boolean
  acquireWatcherRemoval: (path: string) => Promise<{ finish: (removed: boolean) => Promise<void> }>
  stopPtys: () => Promise<void>
  closeWatchers: (path: string) => Promise<void>
  preserveBranchHead: (
    result: RemoveWorktreeResult | undefined,
    fallbackHead: string | undefined
  ) => RemoveWorktreeResult
  finishRemoval: (
    result: RemoveWorktreeResult | undefined,
    rememberBranch: boolean,
    // Why: re-read after the archive hook, which can move the branch out from under the pre-hook row.
    fallbackHead: string | undefined
  ) => void
  /** Fired when Git finished, not on acceptance. */
  onRemoved: () => void
  publish: () => void
}): Promise<RemoveWorktreeResult & { warning?: string }> {
  const { repo, registeredWorktree, localOptions } = args
  const canonicalPath = registeredWorktree.path
  assertWorkspaceNotHeldForRemoval(args.target.id)
  if (args.assertReviewCurrent) {
    await args.assertReviewCurrent()
  }
  const background = removesInBackground(canonicalPath, localOptions)
  const checkoutIdentity = background
    ? await readWorktreeCheckoutIdentity(canonicalPath)
    : undefined
  if (args.mobileRemovalReview?.approvedCheckout) {
    await assertWorktreeCheckoutIdentity(
      canonicalPath,
      args.mobileRemovalReview.approvedCheckout.identity
    )
  }
  const reviewed = args.requireArchiveApproval
    ? archiveCommandReview(getEffectiveHooks(repo)?.scripts.archive)
    : null
  if (reviewed && reviewed.hash !== args.approvedArchiveHash) {
    throw new Error('The archive hook changed. Review it before deleting the workspace.')
  }
  const captured = reviewed
    ? { command: reviewed.script, approved: true }
    : args.approvedArchiveHash !== undefined
      ? captureApprovedArchive(repo, args.approvedArchiveHash)
      : undefined
  const archiveScript = captured ? captured.command : getEffectiveHooks(repo)?.scripts.archive
  let warning: string | undefined
  // Precondition, not an advisory: this runs before the registration refresh, the preflights, the
  // PTY stop and `removeWorktree`, so a throw here leaves every one of them untouched (#19334).
  let archiveHookOverride: ArchiveHookOverride | undefined
  let archiveHookRan = args.mobileRemovalReview?.archiveHookRan === true
  let archiveHookSkipped: ArchiveHookSkipped | undefined
  // a dead checkout has no `.git`, so hooks and git status would act on whatever repo contains it
  const markerMissing = await isCheckoutMissingGitLink(canonicalPath)
  const linkedPaths = markerMissing ? [] : getWorktreeSharedLinkPaths(repo)
  const preflight = {
    target: args.target,
    localOptions: args.hasLocalOptions ? localOptions : undefined,
    markerMissing,
    checkout: checkoutIdentity
      ? { identity: checkoutIdentity, repoPath: repo.path, repoAddedAt: repo.addedAt }
      : undefined,
    linkedPaths,
    force: args.force,
    mobileReview: args.mobileRemovalReview
  }
  if (archiveScript && !archiveHookRan) {
    if (!args.runHooks || captured?.approved === false) {
      warning = `quirky.yaml archive hook skipped for ${canonicalPath}; pass --run-hooks to run it.`
      console.warn(`[hooks] ${warning}`)
      archiveHookSkipped = { reason: 'skipped' }
    } else if (markerMissing) {
      archiveHookSkipped = { reason: 'checkout-missing' }
    } else {
      if (args.mobileRemovalReview) {
        await preflightRegisteredWorktreeRemoval(preflight, registeredWorktree)
      }
      await args.assertReviewCurrent?.()
      assertWorkspaceNotHeldForRemoval(args.target.id)
      const result = captured
        ? await runResolvedHook('archive', canonicalPath, repo, archiveScript)
        : await runHook(
            'archive',
            canonicalPath,
            repo,
            undefined,
            args.hasLocalOptions ? localOptions : undefined
          )
      archiveHookOverride = gateWorktreeRemovalOnArchiveHook({
        worktreePath: canonicalPath,
        result,
        allowFailure: args.allowFailedArchiveHook
      })
      archiveHookRan = !archiveHookOverride
    }
  }

  const acceptedFields = {
    ...(archiveHookOverride ? { archiveHookOverride } : {}),
    ...(archiveHookSkipped ? { archiveHookSkipped } : {}),
    ...(warning ? { warning } : {})
  }
  const archiveFields = {
    ...acceptedFields,
    ...(archiveHookRan ? { archiveHookRan: true as const } : {})
  }
  const refreshedWorktrees = args.hasLocalOptions
    ? await listWorktreesStrict(repo.path, localOptions)
    : await listWorktreesStrict(repo.path)
  const refreshed = findRegisteredDeletableWorktree(
    repo.path,
    canonicalPath,
    refreshedWorktrees,
    CLIENT_REMOVAL_HOME
  )
  if (!refreshed) {
    if (args.assertReviewCurrent) {
      throw new WorktreeCheckoutChangedError(canonicalPath)
    }
    if (!(await isWorktreeRemovedByArchiveHook(registeredWorktree, refreshedWorktrees))) {
      throw new Error(
        `Worktree registration changed during deletion: ${canonicalPath}. Retry deletion.`
      )
    }
    const result = await finishAlreadyRemovedLocalWorktree({
      repoId: repo.id,
      repoPath: repo.path,
      worktree: registeredWorktree,
      deleteBranch: args.deleteBranch,
      localOptions,
      acquireWatcherRemoval: args.acquireWatcherRemoval,
      teardown: args.stopPtys
    })
    try {
      await cleanupRemovedWorktreePushTarget(args)
    } finally {
      args.finishRemoval(result, true, registeredWorktree.head)
    }
    args.publish()
    return { ...result, ...archiveFields }
  }
  try {
    assertWorktreeUnlockedForRemoval(refreshed)
  } catch (error) {
    throw new Error(formatWorktreeRemovalError(error, canonicalPath, args.force))
  }
  if (background) {
    await assertWorktreeCheckoutIdentity(canonicalPath, checkoutIdentity)
  }
  if (args.assertReviewCurrent) {
    await args.assertReviewCurrent()
  }

  let force = await preflightRegisteredWorktreeRemoval(preflight, refreshed, archiveHookRan)

  const gate = await args.acquireWatcherRemoval(canonicalPath)
  let accepted = false
  try {
    await args.stopPtys()
    if (background) {
      await assertWorktreeCheckoutIdentity(canonicalPath, checkoutIdentity)
    }
    if (force && args.mobileRemovalReview) {
      force = await preflightRegisteredWorktreeRemoval(preflight, refreshed, archiveHookRan)
    }
    assertWorkspaceNotHeldForRemoval(args.target.id)
    if (linkedPaths.length > 0) {
      if (args.assertReviewCurrent) {
        await args.assertReviewCurrent()
        assertWorkspaceNotHeldForRemoval(args.target.id)
      }
      await removeWorktreeLinkedPaths(canonicalPath, linkedPaths)
    }
    accepted = true
  } finally {
    if (!accepted) {
      await gate.finish(false)
    }
  }
  const finishArgs = { ...args, force, checkoutIdentity }
  // A phone or bulk review must not be persisted as unattended deletion authority.
  if (args.assertReviewCurrent || (args.mobileRemovalReview && force) || !background) {
    const result = await finishRuntimeLocalWorktreeRemoval(finishArgs, refreshed, gate)
    args.publish()
    return { ...result, ...archiveFields }
  }
  // Why detached: every refusal above already ran, and Git's 20-35 s delete must finish even when the
  // request that asked for it times out; other views read the host's `removing` marker meanwhile.
  void startBackgroundWorktreeRemoval({
    removal: {
      worktreeId: args.target.id,
      repoId: repo.id,
      repoPath: repo.path,
      repoAddedAt: repo.addedAt,
      worktree: refreshed,
      deleteBranch: args.deleteBranch,
      force,
      checkoutIdentity
    },
    run: async (stopSignal) => {
      const result = await finishRuntimeLocalWorktreeRemoval(
        finishArgs,
        refreshed,
        gate,
        stopSignal
      )
      args.onRemoved()
      return { ...result, ...archiveFields }
    },
    publish: () => args.publish(),
    cleanupPushTargetRemote: () => cleanupRemovedWorktreePushTarget(args)
  })
  return { removing: true, ...acceptedFields }
}

export type RuntimeLocalWorktreeRemovalFinishArgs = Pick<
  Parameters<typeof acceptRuntimeRegisteredLocalWorktreeRemoval>[0],
  | 'repo'
  | 'removedPushTarget'
  | 'store'
  | 'localOptions'
  | 'force'
  | 'deleteBranch'
  | 'closeWatchers'
  | 'preserveBranchHead'
  | 'finishRemoval'
  | 'assertReviewCurrent'
> & {
  target: { id: string }
  checkoutIdentity?: WorktreeCheckoutIdentity
  assertRemovalCurrent?: () => void
}

/** Git's delete and everything after it; the refusals and teardown before it already ran. */
export async function finishRuntimeLocalWorktreeRemoval(
  args: RuntimeLocalWorktreeRemovalFinishArgs,
  refreshed: GitWorktreeInfo,
  gate: { finish: (removed: boolean) => Promise<void> },
  checkoutDeleteSignal?: AbortSignal
): Promise<RemoveWorktreeResult> {
  const { repo, localOptions } = args
  const canonicalPath = refreshed.path
  let removalResult: RemoveWorktreeResult | undefined
  let completed = false
  try {
    try {
      removalResult = args.preserveBranchHead(
        await removeWorktree(repo.path, canonicalPath, args.force, {
          ...(!args.deleteBranch ? { deleteBranch: args.deleteBranch } : {}),
          knownRemovedWorktree: refreshed,
          ...localOptions,
          ...(args.assertReviewCurrent
            ? {
                skipMissingGitLinkRecovery: true,
                assertCheckoutCurrent: async () => {
                  await args.assertReviewCurrent?.()
                  assertWorkspaceNotHeldForRemoval(args.target.id)
                }
              }
            : removesInBackground(canonicalPath, localOptions)
              ? {
                  checkoutIdentity: args.checkoutIdentity,
                  assertCheckoutCurrent: async () => {
                    await assertWorktreeCheckoutIdentity(canonicalPath, args.checkoutIdentity)
                    assertWorkspaceNotHeldForRemoval(args.target.id)
                    args.assertRemovalCurrent?.()
                  }
                }
              : {}),
          ...(checkoutDeleteSignal ? { checkoutDeleteSignal } : {})
        }),
        refreshed.head
      )
    } catch (error) {
      if (args.assertReviewCurrent || error instanceof WorktreeCheckoutChangedError) {
        throw error
      }
      const recovered = await recoverPartialLocalWorktreeRemoval({
        error,
        force: args.force,
        canonicalWorktreePath: canonicalPath,
        repoPath: repo.path,
        localWorktreeGitOptions: localOptions,
        registeredWorktree: refreshed,
        checkoutIdentity: args.checkoutIdentity,
        deleteBranch: args.deleteBranch,
        closeWatcher: args.closeWatchers
      })
      if (recovered) {
        removalResult = recovered
        completed = true
      } else if (isOrphanedWorktreeError(error)) {
        if (removesInBackground(canonicalPath, localOptions)) {
          await assertWorktreeCheckoutIdentity(canonicalPath, args.checkoutIdentity)
        }
        await cleanupLocalOrphanedWorktreeDirectory(
          repo.path,
          canonicalPath,
          localOptions,
          args.closeWatchers
        )
        await removeMissingWorktreeRegistration(repo.path, canonicalPath, localOptions).catch(
          () => {}
        )
        await cleanupRemovedWorktreePushTarget(args)
        args.finishRemoval(undefined, false, refreshed.head)
        completed = true
        return {}
      } else {
        throw new Error(formatWorktreeRemovalError(error, canonicalPath, args.force))
      }
    }
    // Why: the worktree is unlisted from here on; a scan that began before the removal is overtaken.
    runWorktreeChangeInvalidators(repo.id)
    completed = true
  } finally {
    await gate.finish(completed)
  }
  await cleanupRemovedWorktreePushTarget(args)
  args.finishRemoval(removalResult, true, refreshed.head)
  return removalResult ?? {}
}

export async function cleanupRemovedWorktreePushTarget(
  args: RuntimeLocalWorktreeRemovalFinishArgs
): Promise<void> {
  await cleanupUnusedWorktreePushTargetRemote(
    args.repo.path,
    args.target.id,
    args.removedPushTarget,
    args.store,
    args.localOptions
  )
}
