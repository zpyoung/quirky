import type { Repo } from '../../../../shared/repo-types'
import type { ExecutionHostId } from '../../../../shared/execution-host'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { assertRemovalHostMatchesRepoRow } from '../repo-host-ownership'
import { isFolderRepo } from '../../../../shared/repo-kind'
import { assertWorktreeUnlockedForRemoval } from '../../../../shared/worktree/removal'
import { isWindowsAbsolutePathLike } from '../../../../shared/cross-platform-path'
import { getLocalProjectWorktreeGitOptions } from '../../../project-runtime-git-options'
import { listWorktreesStrict as listGitWorktreesStrict } from '../../../git/worktree'
import {
  SshHostNotServedError,
  SSH_WORKTREE_REMOVAL_NOT_SERVED_MESSAGE
} from '../../../providers/ssh-host-not-served-error'
import { resolveWorktreeRemovalMetadata } from '../../../worktree-removal-repo-owner'
import { isPrunableGitFileWorktree } from '../../../worktree-prunable-git-file'
import { findRegisteredWorktreeReleasingDiedAddLock } from '../../../died-worktree-add-lock'
import { assertNestedWorktreeRemovalApproval } from '../../../nested-worktree-removal-plan'
import { isCheckoutMissingGitLink } from '../../../git/prunable-worktree-registration-removal'
import { removeStaleLocalWorktreeRegistration } from '../../../local-worktree-removal-recovery'
import { resolveWorktreeRemovalHomeForHost } from '../../../worktree-removal-execution-host-route'
import { getEffectiveHooks, runHook, runResolvedHook } from '../../../hooks'
import { captureApprovedArchive } from '../../../archive-hook-approval'
import type {
  ArchiveHookOverride,
  ArchiveHookSkipped
} from '../../../../shared/worktree/archive-hook-removal-gate'
import { gateWorktreeRemovalOnArchiveHook } from '../../../worktree-archive-hook-gate'
import { withWorktreeRemoveStageSpan } from '../../../observability/instrumentation'
import {
  cleanupUnusedWorktreePushTargetRemote,
  notifyWorktreesChanged
} from '../../worktree-remote'
import { invalidateAuthorizedRootsCache } from '../../registered-worktree-roots-cache'
import { formatWorktreeRemovalError } from '../../worktree-logic'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { isAlreadyRemovedWorktreePath } from './worktree-removal-filesystem'
import { rememberPreservedBranchCleanupTarget } from './preserved-branch-cleanup'
import { removeWorktreeMetadataAndTransientState } from './worktree-removal-ownership'
import { removeFolderWorkspace } from './remove-folder-workspace'
import { removeUnregisteredWorktree } from './remove-unregistered-worktree'
import { removeRegisteredLocalWorktree } from './remove-registered-local-worktree'
import { retryFailedLocalWorktreeRemoval } from './retry-failed-local-worktree-removal'
import { retryFailedRemovalUnlessRegistered } from '../../../worktree-removal-leftover'
import {
  readWorktreeCheckoutIdentity,
  WorktreeCheckoutChangedError
} from '../../../worktree-checkout-identity'
import { removesInBackground } from '../../../worktree-background-removal'
import { workspaceCleanupReviewCurrent } from '../../../workspace-cleanup-removal-review'
import { resolveRepoForExecutionHost } from '../repo-host-ownership'
import { FOLDER_ARCHIVE_REVIEW_CHANGED } from '../../../../shared/rpc-contract/folder-archive-review'
import { sidebarRemovalCurrent } from '../../../sidebar-removal-review'
import { assertWorkspaceNotHeldForRemoval } from '../../../workspace-cleanup-holds'

export async function executeWorktreeRemoval(
  context: WorktreeIpcContext,
  args: RemoveWorktreeArgs,
  repo: Repo,
  repoId: string,
  worktreePath: string,
  removalHostId: ExecutionHostId
): Promise<RemoveWorktreeResult> {
  const { mainWindow, store, runtime } = context
  const assertSidebarCurrent = args.sidebarRemovalReceipt
    ? sidebarRemovalCurrent(store, args.worktreeId, args.sidebarRemovalReceipt)
    : undefined
  const assertReviewCurrent =
    args.workspaceCleanupReceipt !== undefined
      ? workspaceCleanupReviewCurrent(
          () => resolveRepoForExecutionHost(store, repoId, removalHostId),
          worktreePath,
          args.workspaceCleanupReceipt
        )
      : assertSidebarCurrent
  if (
    args.folderArchiveTarget &&
    (!isFolderRepo(repo) || !args.approvedFolderArchiveHash || args.skipArchive)
  ) {
    throw new Error(FOLDER_ARCHIVE_REVIEW_CHANGED)
  }
  if (isFolderRepo(repo)) {
    if (args.workspaceCleanupReceipt) {
      throw new WorktreeCheckoutChangedError(worktreePath)
    }
    return removeFolderWorkspace(context, args, repo, repoId, removalHostId, assertSidebarCurrent)
  }
  assertRemovalHostMatchesRepoRow(repo, repoId, removalHostId)
  await assertSidebarCurrent?.()
  if (repo.connectionId) {
    throw new SshHostNotServedError(repo.connectionId, SSH_WORKTREE_REMOVAL_NOT_SERVED_MESSAGE)
  }
  const localWorktreeGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  const hasLocalWorktreeGitOptions = Object.keys(localWorktreeGitOptions).length > 0
  const registeredWorktrees = hasLocalWorktreeGitOptions
    ? await listGitWorktreesStrict(repo.path, localWorktreeGitOptions)
    : await listGitWorktreesStrict(repo.path)
  const removedMeta = resolveWorktreeRemovalMetadata(store, repoId, args.worktreeId, removalHostId)
  const removedPushTarget = removedMeta?.pushTarget
  const registeredWorktree = await findRegisteredWorktreeReleasingDiedAddLock(
    repo.path,
    worktreePath,
    registeredWorktrees,
    resolveWorktreeRemovalHomeForHost(removalHostId),
    localWorktreeGitOptions
  )
  if (args.expectedCheckout) {
    assertNestedWorktreeRemovalApproval(registeredWorktree ? [registeredWorktree] : [], [
      args.expectedCheckout
    ])
  }
  if (assertReviewCurrent) {
    if (!registeredWorktree) {
      throw new WorktreeCheckoutChangedError(worktreePath)
    }
    await assertReviewCurrent()
  }
  if (
    !assertReviewCurrent &&
    (await retryFailedRemovalUnlessRegistered(
      args.worktreeId,
      worktreePath,
      registeredWorktrees,
      () => retryFailedLocalWorktreeRemoval(context, args, removalHostId)
    ))
  ) {
    return { removing: true }
  }
  if (!registeredWorktree) {
    return removeUnregisteredWorktree(
      context,
      args,
      repo,
      repoId,
      worktreePath,
      removalHostId,
      registeredWorktrees,
      removedMeta,
      removedPushTarget,
      localWorktreeGitOptions
    )
  }
  const canonicalWorktreePath = registeredWorktree.path

  const deleteBranch = removedMeta?.preserveBranchOnDelete !== true

  try {
    assertWorktreeUnlockedForRemoval(registeredWorktree)
  } catch (error) {
    throw new Error(formatWorktreeRemovalError(error, canonicalWorktreePath, args.force ?? false))
  }

  // Missing checkouts have nothing to archive; malformed rows must not touch the parent checkout.
  if (
    (await isPrunableGitFileWorktree(registeredWorktree, localWorktreeGitOptions)) ||
    ((registeredWorktree.prunable === true ||
      (args.force === true &&
        process.platform === 'win32' &&
        (isWindowsAbsolutePathLike(canonicalWorktreePath) || !!localWorktreeGitOptions.wslDistro) &&
        removedMeta)) &&
      (await isAlreadyRemovedWorktreePath(canonicalWorktreePath, localWorktreeGitOptions)))
  ) {
    if (assertReviewCurrent) {
      throw new WorktreeCheckoutChangedError(canonicalWorktreePath)
    }
    const removalResult = await removeStaleLocalWorktreeRegistration({
      canonicalWorktreePath,
      repoPath: repo.path,
      localWorktreeGitOptions,
      registeredWorktree,
      deleteBranch
    })
    await cleanupUnusedWorktreePushTargetRemote(
      repo.path,
      args.worktreeId,
      removedPushTarget,
      store,
      localWorktreeGitOptions
    )
    rememberPreservedBranchCleanupTarget(
      args.worktreeId,
      removalHostId,
      removalResult,
      registeredWorktree.head,
      removedPushTarget
    )
    runtime.clearOptimisticReconcileToken(args.worktreeId)
    removeWorktreeMetadataAndTransientState(
      { store, runtime },
      args.worktreeId,
      removalHostId,
      args.snapshotPruneBatchId
    )
    invalidateAuthorizedRootsCache()
    notifyWorktreesChanged(mainWindow, repoId)
    return getEffectiveHooks(repo)?.scripts.archive
      ? { ...removalResult, archiveHookSkipped: { reason: 'checkout-missing' } }
      : (removalResult ?? {})
  }

  const checkoutIdentity = removesInBackground(canonicalWorktreePath, localWorktreeGitOptions)
    ? await readWorktreeCheckoutIdentity(canonicalWorktreePath)
    : undefined

  const captured =
    args.approvedArchiveHash !== undefined
      ? captureApprovedArchive(repo, args.approvedArchiveHash)
      : undefined
  const archiveScript = captured ? captured.command : getEffectiveHooks(repo)?.scripts.archive

  // Precondition, not an advisory (#19334): both branches below stop PTYs and delete the
  // checkout, so a hook failure has to throw here — before either is reached.
  let archiveHookOverride: ArchiveHookOverride | undefined
  let archiveHookRan = false
  let archiveHookSkipped: ArchiveHookSkipped | undefined
  if (archiveScript) {
    if (args.skipArchive || captured?.approved === false) {
      archiveHookSkipped = { reason: 'skipped' }
    } else if (await isCheckoutMissingGitLink(canonicalWorktreePath)) {
      archiveHookSkipped = { reason: 'checkout-missing' }
    } else {
      await withWorktreeRemoveStageSpan('archive_hook', 'local', async () => {
        await assertReviewCurrent?.()
        assertWorkspaceNotHeldForRemoval(args.worktreeId)
        const result = captured
          ? await runResolvedHook('archive', canonicalWorktreePath, repo, archiveScript)
          : await runHook(
              'archive',
              canonicalWorktreePath,
              repo,
              undefined,
              localWorktreeGitOptions
            )
        archiveHookOverride = gateWorktreeRemovalOnArchiveHook({
          worktreePath: canonicalWorktreePath,
          result,
          allowFailure: args.allowFailedArchiveHook === true
        })
        archiveHookRan = !archiveHookOverride
      })
    }
  }

  return removeRegisteredLocalWorktree(
    context,
    args,
    repo,
    repoId,
    registeredWorktree,
    removalHostId,
    removedPushTarget,
    localWorktreeGitOptions,
    hasLocalWorktreeGitOptions,
    deleteBranch,
    checkoutIdentity,
    assertReviewCurrent,
    {
      ...(archiveHookOverride ? { archiveHookOverride } : {}),
      ...(archiveHookRan ? { archiveHookRan: true as const } : {}),
      ...(archiveHookSkipped ? { archiveHookSkipped } : {})
    }
  )
}
