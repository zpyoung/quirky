import type { Repo } from '../../../../shared/repo-types'
import type { ExecutionHostId } from '../../../../shared/execution-host'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import type { GitPushTarget, GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { LocalProjectWorktreeGitOptions } from '../../../project-runtime-git-options'
import { preservedBranchCleanupScopeKey } from '../../../../shared/preserved-branch-cleanup'
import {
  assertWorktreeDoesNotContainRegisteredWorktree,
  canCleanupUnregisteredQuirkyWorktreeDirectory,
  canSafelyRemoveOrphanedWorktreeDirectory,
  isDangerousWorktreeRemovalPath,
  ORPHANED_WORKTREE_DIRECTORY_MESSAGE,
  UNREGISTERED_MISSING_WORKTREE_MESSAGE
} from '../../../worktree-removal-safety'
import { resolveWorktreeRemovalHomeForHost } from '../../../worktree-removal-execution-host-route'
import {
  getLocalWorktreePathAccess,
  removeLocalWorktreePath,
  toLocalWorktreeRuntimePath
} from '../../../local-worktree-filesystem'
import {
  cleanupUnusedWorktreePushTargetRemote,
  notifyWorktreesChanged
} from '../../worktree-remote'
import { invalidateAuthorizedRootsCache } from '../../registered-worktree-roots-cache'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { preservedBranchCleanupByScope } from './preserved-branch-cleanup'
import {
  removeWorktreeMetadataAndTransientState,
  stopPtysForDestructiveWorktreeRemoval
} from './worktree-removal-ownership'
import { isAlreadyRemovedWorktreePath } from './worktree-removal-filesystem'
import { getEffectiveHooks } from '../../../hooks'

export async function removeUnregisteredWorktree(
  context: WorktreeIpcContext,
  args: RemoveWorktreeArgs,
  repo: Repo,
  repoId: string,
  worktreePath: string,
  removalHostId: ExecutionHostId,
  registeredWorktrees: GitWorktreeInfo[],
  removedMeta: WorktreeMeta | undefined,
  removedPushTarget: GitPushTarget | undefined,
  localWorktreeGitOptions: LocalProjectWorktreeGitOptions
): Promise<RemoveWorktreeResult> {
  const { mainWindow, store, runtime } = context
  const removalHome = resolveWorktreeRemovalHomeForHost(removalHostId)
  let canCleanOrphanedDirectory = false
  if (
    canCleanupUnregisteredQuirkyWorktreeDirectory({
      meta: removedMeta
    })
  ) {
    const access = getLocalWorktreePathAccess(localWorktreeGitOptions)
    canCleanOrphanedDirectory =
      !isDangerousWorktreeRemovalPath(worktreePath, repo.path, removalHome) &&
      (await canSafelyRemoveOrphanedWorktreeDirectory(
        toLocalWorktreeRuntimePath(worktreePath, localWorktreeGitOptions),
        toLocalWorktreeRuntimePath(repo.path, localWorktreeGitOptions),
        removalHome,
        access.statPath,
        access.readPath
      ))
  }
  if (canCleanOrphanedDirectory) {
    assertWorktreeDoesNotContainRegisteredWorktree(worktreePath, registeredWorktrees)
    if (!args.force) {
      throw new Error(ORPHANED_WORKTREE_DIRECTORY_MESSAGE)
    }
    const removalGate = await runtime.acquireFileWatcherRemoval(worktreePath)
    let removalCompleted = false
    try {
      await stopPtysForDestructiveWorktreeRemoval(runtime, args.worktreeId, {
        allowUnverifiedStop: args.allowUnverifiedPtyStop
      })
      await removeLocalWorktreePath(worktreePath, localWorktreeGitOptions)
      removalCompleted = true
    } finally {
      await removalGate.finish(removalCompleted)
    }
    await cleanupUnusedWorktreePushTargetRemote(
      repo.path,
      args.worktreeId,
      removedPushTarget,
      store,
      localWorktreeGitOptions
    )
    invalidateAuthorizedRootsCache()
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
    notifyWorktreesChanged(mainWindow, repoId)
    return getEffectiveHooks(repo)?.scripts.archive
      ? { archiveHookSkipped: { reason: 'not-attempted' } }
      : {}
  }
  if (await isAlreadyRemovedWorktreePath(worktreePath, localWorktreeGitOptions)) {
    if (!args.force && !removedMeta) {
      // Why: without persisted metadata, require the renderer recovery path before deleting Quirky-only state for an unregistered path.
      throw new Error(UNREGISTERED_MISSING_WORKTREE_MESSAGE)
    }
    // Why: a manually deleted worktree is already gone; persisted metadata proves it was an Quirky-known row, so no force is needed.
    await cleanupUnusedWorktreePushTargetRemote(
      repo.path,
      args.worktreeId,
      removedPushTarget,
      store,
      localWorktreeGitOptions
    )
    invalidateAuthorizedRootsCache()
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
    notifyWorktreesChanged(mainWindow, repoId)
    return getEffectiveHooks(repo)?.scripts.archive
      ? { archiveHookSkipped: { reason: 'checkout-missing' } }
      : {}
  }
  throw new Error(`Refusing to delete unregistered worktree path: ${worktreePath}`)
}
