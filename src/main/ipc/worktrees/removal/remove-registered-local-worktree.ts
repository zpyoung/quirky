import type { Repo } from '../../../../shared/repo-types'
import type { ExecutionHostId } from '../../../../shared/execution-host'
import type {
  ArchiveHookRemovalFields,
  RemoveWorktreeResult
} from '../../../../shared/worktree/create-types'
import type { GitPushTarget, GitWorktreeInfo } from '../../../../shared/worktree/types'
import { assertWorktreeUnlockedForRemoval } from '../../../../shared/worktree/removal'
import type { LocalProjectWorktreeGitOptions } from '../../../project-runtime-git-options'
import {
  assertWorktreeCleanForRemoval,
  listWorktreesStrict as listGitWorktreesStrict,
  removeWorktree
} from '../../../git/worktree'
import { removeMissingWorktreeRegistration } from '../../../git/worktree-removal'
import { getWorktreeSharedLinkPaths } from '../../../git/worktree-shared-directories'
import { cleanupLocalOrphanedWorktreeDirectory } from '../../../local-orphaned-worktree-cleanup'
import { isCheckoutMissingGitLink } from '../../../git/prunable-worktree-registration-removal'
import { recoverPartialLocalWorktreeRemoval } from '../../../local-worktree-removal-recovery'
import { withWorktreeRemoveStageSpan } from '../../../observability/instrumentation'
import { assertNestedWorktreeRemovalApproval } from '../../../nested-worktree-removal-plan'
import { findRegisteredDeletableWorktree } from '../../../worktree-removal-safety'
import { CLIENT_REMOVAL_HOME } from '../../../worktree-removal-home-guard'
import { cleanupUnusedWorktreePushTargetRemote } from '../../worktree-remote'
import {
  findExistingWorktreeSymlinkPaths,
  removeWorktreeLinkedPaths
} from '../../worktree-symlinks'
import { invalidateAuthorizedRootsCacheForRepo } from '../../registered-worktree-roots-scoped-invalidation'
import { runWorktreeChangeInvalidators } from '../../worktree-change-invalidators'
import {
  formatWorktreeRemovalError,
  isOrphanCompatiblePreflightError,
  isOrphanedWorktreeError
} from '../../worktree-logic'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import {
  preserveBranchHeadFallback,
  preservedBranchCleanupByScope,
  rememberPreservedBranchCleanupTarget
} from './preserved-branch-cleanup'
import {
  removeWorktreeMetadataAndTransientState,
  stopPtysForDestructiveWorktreeRemoval
} from './worktree-removal-ownership'
import {
  finishAlreadyRemovedLocalWorktree,
  isWorktreeRemovedByArchiveHook
} from '../../../already-removed-local-worktree'
import { preservedBranchCleanupScopeKey } from '../../../../shared/preserved-branch-cleanup'
import {
  removesInBackground,
  startBackgroundWorktreeRemoval
} from '../../../worktree-background-removal'
import {
  assertWorktreeCheckoutIdentity,
  WorktreeCheckoutChangedError,
  type WorktreeCheckoutIdentity
} from '../../../worktree-checkout-identity'
import { assertWorkspaceNotHeldForRemoval } from '../../../workspace-cleanup-holds'

export async function removeRegisteredLocalWorktree(
  context: WorktreeIpcContext,
  args: RemoveWorktreeArgs,
  repo: Repo,
  repoId: string,
  registeredWorktree: GitWorktreeInfo,
  removalHostId: ExecutionHostId,
  removedPushTarget: GitPushTarget | undefined,
  localWorktreeGitOptions: LocalProjectWorktreeGitOptions,
  hasLocalWorktreeGitOptions: boolean,
  deleteBranch: boolean,
  checkoutIdentity: WorktreeCheckoutIdentity | undefined,
  assertReviewCurrent?: () => Promise<void>,
  archiveHookOutcome: ArchiveHookRemovalFields = {}
): Promise<RemoveWorktreeResult> {
  const { runtime } = context
  const canonicalWorktreePath = registeredWorktree.path
  const refreshedWorktrees = hasLocalWorktreeGitOptions
    ? await listGitWorktreesStrict(repo.path, localWorktreeGitOptions)
    : await listGitWorktreesStrict(repo.path)
  const refreshedRegisteredWorktree = findRegisteredDeletableWorktree(
    repo.path,
    canonicalWorktreePath,
    refreshedWorktrees,
    CLIENT_REMOVAL_HOME
  )
  if (!refreshedRegisteredWorktree) {
    if (assertReviewCurrent) {
      throw new WorktreeCheckoutChangedError(canonicalWorktreePath)
    }
    if (!(await isWorktreeRemovedByArchiveHook(registeredWorktree, refreshedWorktrees))) {
      throw new Error(
        `Worktree registration changed during deletion: ${canonicalWorktreePath}. Retry deletion.`
      )
    }
    const alreadyRemoved = await finishAlreadyRemovedLocalWorktree({
      repoId,
      repoPath: repo.path,
      worktree: registeredWorktree,
      deleteBranch,
      localOptions: localWorktreeGitOptions,
      acquireWatcherRemoval: (path) => runtime.acquireFileWatcherRemoval(path),
      teardown: () =>
        stopPtysForDestructiveWorktreeRemoval(runtime, args.worktreeId, {
          allowUnverifiedStop: args.allowUnverifiedPtyStop
        })
    })
    await cleanupUnusedWorktreePushTargetRemote(
      repo.path,
      args.worktreeId,
      removedPushTarget,
      context.store,
      localWorktreeGitOptions
    )
    rememberPreservedBranchCleanupTarget(
      args.worktreeId,
      removalHostId,
      alreadyRemoved,
      registeredWorktree.head,
      removedPushTarget
    )
    runtime.clearOptimisticReconcileToken(args.worktreeId)
    removeWorktreeMetadataAndTransientState(
      { store: context.store, runtime },
      args.worktreeId,
      removalHostId,
      args.snapshotPruneBatchId
    )
    invalidateAuthorizedRootsCacheForRepo(context.store, repoId)
    runtime.publishWorktreeRemovalChange(repoId)
    return { ...alreadyRemoved, ...archiveHookOutcome }
  }
  if (args.expectedCheckout) {
    assertNestedWorktreeRemovalApproval([refreshedRegisteredWorktree], [args.expectedCheckout])
  }
  try {
    // Why: an archive hook can race another Git client that locks the row; recheck before linked-path/watcher/terminal teardown.
    assertWorktreeUnlockedForRemoval(refreshedRegisteredWorktree)
  } catch (error) {
    throw new Error(formatWorktreeRemovalError(error, canonicalWorktreePath, args.force ?? false))
  }

  const background = removesInBackground(canonicalWorktreePath, localWorktreeGitOptions)
  if (background) {
    await assertWorktreeCheckoutIdentity(canonicalWorktreePath, checkoutIdentity)
  }
  if (assertReviewCurrent) {
    await assertReviewCurrent()
  }
  // Why: `quirky.yaml` shared directories are symlinked in too, and a
  // directory-only ignore rule leaves those links untracked, so removal must
  // tolerate and unlink them exactly like the per-user shared paths.
  // a dead checkout has no `.git`, so git status would walk up into whatever repo contains it
  const markerMissing = await isCheckoutMissingGitLink(canonicalWorktreePath)
  const linkedPaths = markerMissing ? [] : getWorktreeSharedLinkPaths(repo)
  const ignoredLinkedPaths =
    args.force || markerMissing
      ? []
      : await findExistingWorktreeSymlinkPaths(canonicalWorktreePath, linkedPaths)
  try {
    await (markerMissing
      ? undefined
      : hasLocalWorktreeGitOptions
        ? assertWorktreeCleanForRemoval(canonicalWorktreePath, args.force ?? false, {
            ...localWorktreeGitOptions,
            ...(ignoredLinkedPaths.length > 0 ? { ignoredUntrackedPaths: ignoredLinkedPaths } : {})
          })
        : ignoredLinkedPaths.length > 0
          ? assertWorktreeCleanForRemoval(canonicalWorktreePath, args.force ?? false, {
              ignoredUntrackedPaths: ignoredLinkedPaths
            })
          : assertWorktreeCleanForRemoval(canonicalWorktreePath, args.force ?? false))
  } catch (error) {
    if (assertReviewCurrent || !isOrphanCompatiblePreflightError(error)) {
      throw new Error(formatWorktreeRemovalError(error, canonicalWorktreePath, args.force ?? false))
    }
    // Why: Git can still classify this as an orphan after preflight; keep strict PTY teardown before any recursive fallback deletion.
  }

  const removalGate = await withWorktreeRemoveStageSpan('watcher_gate', 'local', async () =>
    runtime.acquireFileWatcherRemoval(canonicalWorktreePath)
  )
  let accepted = false
  try {
    // Why: hold the watcher/terminal gate through Git and any recursive fallback so no late spawn recreates a native handle.
    // Linked-path deletion is destructive too, so PTYs must release every handle before Windows or WSL filesystem cleanup starts.
    await withWorktreeRemoveStageSpan('pty_sweep', 'local', async () => {
      await stopPtysForDestructiveWorktreeRemoval(runtime, args.worktreeId, {
        allowUnverifiedStop: args.allowUnverifiedPtyStop
      })
    })
    if (background) {
      await assertWorktreeCheckoutIdentity(canonicalWorktreePath, checkoutIdentity)
    }
    assertWorkspaceNotHeldForRemoval(args.worktreeId)

    // Why: preflight only ignored these paths, not mutated them; keep watcher installs fenced through Git removal.
    if (linkedPaths.length > 0) {
      if (assertReviewCurrent) {
        await assertReviewCurrent()
        assertWorkspaceNotHeldForRemoval(args.worktreeId)
      }
      await removeWorktreeLinkedPaths(canonicalWorktreePath, linkedPaths)
    }
    accepted = true
  } finally {
    if (!accepted) {
      await removalGate.finish(false)
    }
  }

  const cleanupPushTarget = () =>
    cleanupUnusedWorktreePushTargetRemote(
      repo.path,
      args.worktreeId,
      removedPushTarget,
      context.store,
      localWorktreeGitOptions
    )
  const finish = (checkoutDeleteSignal?: AbortSignal): Promise<RemoveWorktreeResult> =>
    finishLocalWorktreeRemoval({
      context,
      args,
      repo,
      repoId,
      canonicalWorktreePath,
      removalHostId,
      removedPushTarget,
      localWorktreeGitOptions,
      hasLocalWorktreeGitOptions,
      deleteBranch,
      refreshedRegisteredWorktree,
      removalGate,
      checkoutIdentity,
      assertReviewCurrent,
      checkoutDeleteSignal,
      cleanupPushTarget
    })
  // A bulk review cannot be replayed unattended after a restart or partial delete.
  if (assertReviewCurrent || !background) {
    const result = await finish()
    runtime.publishWorktreeRemovalChange(repoId)
    return { ...result, ...archiveHookOutcome }
  }
  // Why detached: every refusal above already ran, and Git's 20-35 s delete must finish even when the
  // request that asked for it goes away; other views read the host's `removing` marker meanwhile.
  void startBackgroundWorktreeRemoval({
    removal: {
      worktreeId: args.worktreeId,
      repoId,
      repoAddedAt: repo.addedAt,
      repoPath: repo.path,
      worktree: refreshedRegisteredWorktree,
      checkoutIdentity,
      deleteBranch,
      force: args.force ?? false
    },
    run: async (stopSignal) => {
      const result = await finish(stopSignal)
      context.options?.onWorktreeLifecycle?.({
        kind: 'removed',
        worktreeId: args.worktreeId,
        path: canonicalWorktreePath
      })
      return { ...result, ...archiveHookOutcome }
    },
    publish: () => runtime.publishWorktreeRemovalChange(repoId),
    cleanupPushTargetRemote: cleanupPushTarget
  })
  return { removing: true, ...archiveHookOutcome }
}

async function finishLocalWorktreeRemoval({
  context,
  args,
  repo,
  repoId,
  canonicalWorktreePath,
  removalHostId,
  removedPushTarget,
  localWorktreeGitOptions,
  hasLocalWorktreeGitOptions,
  deleteBranch,
  refreshedRegisteredWorktree,
  removalGate,
  checkoutIdentity,
  assertReviewCurrent,
  checkoutDeleteSignal,
  cleanupPushTarget
}: {
  context: WorktreeIpcContext
  args: RemoveWorktreeArgs
  repo: Repo
  repoId: string
  canonicalWorktreePath: string
  removalHostId: ExecutionHostId
  removedPushTarget: GitPushTarget | undefined
  localWorktreeGitOptions: LocalProjectWorktreeGitOptions
  hasLocalWorktreeGitOptions: boolean
  deleteBranch: boolean
  refreshedRegisteredWorktree: GitWorktreeInfo
  removalGate: { finish: (removed: boolean) => Promise<void> }
  checkoutIdentity: WorktreeCheckoutIdentity | undefined
  assertReviewCurrent?: () => Promise<void>
  checkoutDeleteSignal?: AbortSignal
  cleanupPushTarget: () => Promise<void>
}): Promise<RemoveWorktreeResult> {
  const { store, runtime } = context
  let removalResult: RemoveWorktreeResult | undefined
  let removalCompleted = false
  try {
    try {
      const removeOptions = {
        ...(!deleteBranch ? { deleteBranch } : {}),
        // Why: reuse the authoritative worktree list already computed here instead of rescanning siblings on the hot delete path.
        knownRemovedWorktree: refreshedRegisteredWorktree,
        ...(hasLocalWorktreeGitOptions ? localWorktreeGitOptions : {}),
        ...(assertReviewCurrent
          ? {
              skipMissingGitLinkRecovery: true,
              assertCheckoutCurrent: async () => {
                await assertReviewCurrent()
                assertWorkspaceNotHeldForRemoval(args.worktreeId)
              }
            }
          : removesInBackground(canonicalWorktreePath, localWorktreeGitOptions)
            ? {
                checkoutIdentity,
                assertCheckoutCurrent: async () => {
                  await assertWorktreeCheckoutIdentity(canonicalWorktreePath, checkoutIdentity)
                  assertWorkspaceNotHeldForRemoval(args.worktreeId)
                }
              }
            : {}),
        checkoutDeleteSignal
      }
      removalResult = preserveBranchHeadFallback(
        await withWorktreeRemoveStageSpan('git_remove', 'local', async () =>
          removeWorktree(repo.path, canonicalWorktreePath, args.force ?? false, removeOptions)
        ),
        refreshedRegisteredWorktree.head
      )
    } catch (error) {
      if (assertReviewCurrent || error instanceof WorktreeCheckoutChangedError) {
        throw error
      }
      // Why: Git deregisters the worktree before its recursive delete, so a failed delete can leave the folder behind.
      const recoveredRemovalResult = await recoverPartialLocalWorktreeRemoval({
        error,
        force: args.force ?? false,
        canonicalWorktreePath,
        repoPath: repo.path,
        localWorktreeGitOptions,
        registeredWorktree: refreshedRegisteredWorktree,
        checkoutIdentity,
        deleteBranch,
        closeWatcher: (worktreePath) => runtime.closeFileWatchersForRemoval(worktreePath)
      })
      if (recoveredRemovalResult) {
        removalResult = recoveredRemovalResult
        removalCompleted = true
      } else if (isOrphanedWorktreeError(error)) {
        if (removesInBackground(canonicalWorktreePath, localWorktreeGitOptions)) {
          await assertWorktreeCheckoutIdentity(canonicalWorktreePath, checkoutIdentity)
        }
        // If git no longer tracks this worktree, clean up the directory and metadata
        console.warn(
          `[worktrees] Orphaned worktree detected at ${canonicalWorktreePath}, cleaning up`
        )
        await cleanupLocalOrphanedWorktreeDirectory(
          repo.path,
          canonicalWorktreePath,
          localWorktreeGitOptions,
          (path) => runtime.closeFileWatchersForRemoval(path)
        )
        // the failed remove left Git's registration; drop only this one so its branch is free
        await removeMissingWorktreeRegistration(
          repo.path,
          canonicalWorktreePath,
          localWorktreeGitOptions
        ).catch(() => {})
        await cleanupPushTarget()
        runtime.clearOptimisticReconcileToken(args.worktreeId)
        removeWorktreeMetadataAndTransientState(
          { store, runtime },
          args.worktreeId,
          removalHostId,
          args.snapshotPruneBatchId
        )
        preservedBranchCleanupByScope.delete(
          preservedBranchCleanupScopeKey({
            worktreeId: args.worktreeId,
            hostId: removalHostId
          })
        )
        invalidateAuthorizedRootsCacheForRepo(store, repoId)
        removalCompleted = true
        return {}
      } else {
        throw new Error(
          formatWorktreeRemovalError(error, canonicalWorktreePath, args.force ?? false)
        )
      }
    }
    // Why: the worktree is unlisted from here on; a scan that began before the removal is overtaken.
    runWorktreeChangeInvalidators(repoId)
    removalCompleted = true
  } finally {
    await removalGate.finish(removalCompleted)
  }
  await cleanupPushTarget()
  rememberPreservedBranchCleanupTarget(
    args.worktreeId,
    removalHostId,
    removalResult,
    refreshedRegisteredWorktree.head,
    removedPushTarget
  )
  runtime.clearOptimisticReconcileToken(args.worktreeId)
  await withWorktreeRemoveStageSpan('metadata_purge', 'local', async () => {
    removeWorktreeMetadataAndTransientState(
      { store, runtime },
      args.worktreeId,
      removalHostId,
      args.snapshotPruneBatchId
    )
  })
  await withWorktreeRemoveStageSpan('cache_invalidation', 'local', async () => {
    invalidateAuthorizedRootsCacheForRepo(store, repoId)
  })
  return removalResult ?? {}
}
