import type { QuirkyRuntimeWithRemoveManagedWorktree } from './workspace-removal'
import type { RuntimeStore } from '../runtime-store-contract'
import type { RuntimeWorktreeRemovalTarget } from '../runtime-worktree-selection'
import type { Repo } from '../../../shared/repo-types'
import type { ExecutionHostId } from '../../../shared/execution-host'
import type { WorktreeTeardownRuntime } from '../worktree-teardown'
import { splitWorktreeId, splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import { parseExecutionHostId } from '../../../shared/execution-host'
import { invalidateAuthorizedRootsCache } from '../../ipc/registered-worktree-roots-cache'
import { isFolderRepo } from '../../../shared/repo-kind'
import { getRuntimeFolderWorkspaceRootId } from '../runtime-folder-workspace'
import { killAllProcessesForWorktree } from '../worktree-teardown'
import { teardownFolderWorkspacePtys } from '../folder-workspace-pty-teardown'
import { teardownStops } from '../owned-session-teardown-policy'
import { removeFolderWorkspaceSetupRunner } from '../../folder-workspace-hooks'
import { folderRepoArchiveGuard, runApprovedFolderArchiveHook } from '../../folder-archive-hook'
import {
  FOLDER_ARCHIVE_REVIEW_CHANGED,
  type FolderArchiveTarget
} from '../../../shared/rpc-contract/folder-archive-review'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { runSerializedWorktreeRemovalAcceptance } from '../../worktree-removal-acceptance-queue'
import { assertWorkspaceNotHeldForRemoval } from '../../workspace-cleanup-holds'
import type { RemoveWorktreeResult } from '../../../shared/worktree/create-types'
import { resolveWorktreeRemovalMetadata } from '../../worktree-removal-repo-owner'

type WorkspaceRegistrationRemovalRuntime = WorktreeTeardownRuntime &
  Pick<
    QuirkyRuntimeWithRemoveManagedWorktree,
    | 'getLocalProvider'
    | 'onPtyStopped'
    | 'acquireFileWatcherRemoval'
    | 'clearOptimisticReconcileToken'
    | 'removeWorktreeMetadataAndHistory'
    | 'preservedBranchCleanup'
    | 'invalidateResolvedWorktreeCache'
    | 'invalidateWorktreeScanCacheForRepo'
    | 'notifyWorktreesChanged'
  >

export async function removeOrphanOrFolderWorktree({
  runtime,
  store,
  removalTarget,
  cleanupHostId,
  removalHostId,
  repo,
  approvedFolderArchiveHash,
  folderArchiveTarget,
  allowFailedArchiveHook,
  assertSidebarCurrent
}: {
  runtime: WorkspaceRegistrationRemovalRuntime
  store: RuntimeStore
  removalTarget: RuntimeWorktreeRemovalTarget
  cleanupHostId?: ExecutionHostId
  removalHostId?: ExecutionHostId
  repo?: Repo
  approvedFolderArchiveHash?: string
  folderArchiveTarget?: FolderArchiveTarget
  allowFailedArchiveHook: boolean
  assertSidebarCurrent?: () => Promise<void>
}): Promise<(RemoveWorktreeResult & { warning?: string }) | undefined> {
  if (
    folderArchiveTarget &&
    (!repo ||
      !isFolderRepo(repo) ||
      removalHostId !== LOCAL_EXECUTION_HOST_ID ||
      !approvedFolderArchiveHash)
  ) {
    throw new Error(FOLDER_ARCHIVE_REVIEW_CHANGED)
  }
  if (!repo) {
    const orphanHost = parseExecutionHostId(store.getWorktreeMeta(removalTarget.id)?.hostId)
    if (cleanupHostId && orphanHost?.id !== cleanupHostId) {
      throw new Error(
        `Workspace identity for ${removalTarget.id} no longer belongs to ${cleanupHostId}. Refresh projects and try again.`
      )
    }
    const ptyProvider = runtime.getLocalProvider()
    const externalOrphanHost = orphanHost?.kind === 'ssh' || orphanHost?.kind === 'runtime'
    if (ptyProvider) {
      await killAllProcessesForWorktree(removalTarget.id, {
        runtime,
        resolvedWorktreeId: removalTarget.id,
        ...(orphanHost?.kind === 'ssh' ? { resolvedConnectionId: orphanHost.targetId } : {}),
        ...(orphanHost?.kind === 'runtime'
          ? { resolvedRuntimeEnvironmentId: orphanHost.environmentId }
          : {}),
        localProvider: ptyProvider,
        onPtyStopped: runtime.onPtyStopped ?? undefined,
        // A structured session is on no PTY surface, so the sweeps above leave it attached to a
        // workspace this removal is about to forget. Closed best-effort, exactly like those PTYs.
        closeStructuredSessions: teardownStops('worktree-removal', 'structured-chat'),
        ...(externalOrphanHost
          ? { includeProviderInventory: false, includeLocalRegistry: false }
          : {})
      }).catch((error) => {
        console.warn(`[worktree-teardown] orphan cleanup failed for ${removalTarget.id}:`, error)
      })
    }
    const orphanFullPath = splitWorktreeId(removalTarget.id)?.worktreePath
    const orphanWatcherPath =
      splitWorktreeIdForFilesystem(removalTarget.id)?.worktreePath === orphanFullPath
        ? orphanFullPath
        : undefined
    if (orphanWatcherPath) {
      await runtime
        .acquireFileWatcherRemoval(
          orphanWatcherPath,
          orphanHost?.kind === 'ssh' ? orphanHost.targetId : undefined
        )
        .then((gate) => gate.finish(false))
        .catch(() => {})
    }
    runtime.clearOptimisticReconcileToken(removalTarget.id)
    runtime.removeWorktreeMetadataAndHistory(
      store,
      removalTarget.id,
      cleanupHostId ?? orphanHost?.id
    )
    runtime.preservedBranchCleanup.delete(removalTarget.id, cleanupHostId)
    runtime.invalidateResolvedWorktreeCache()
    runtime.invalidateWorktreeScanCacheForRepo(removalTarget.repoId)
    invalidateAuthorizedRootsCache()
    runtime.notifyWorktreesChanged(removalTarget.repoId)
    return {
      warning: `Project ${removalTarget.repoId} is no longer tracked, so ${removalTarget.path} was forgotten without deleting the directory or its Git worktree registration.`
    }
  }

  if (!isFolderRepo(repo)) {
    return undefined
  }
  if (removalTarget.id === getRuntimeFolderWorkspaceRootId(repo)) {
    throw new Error('Cannot delete the project root workspace. Remove the folder project instead.')
  }
  // Resolved, not raw: a folder repo naming its owner only as `executionHostId: 'ssh:*'` used to
  // tear down its PTYs and history on the client. A `runtime:` host answers null — its nested
  // target is addressable only inside that environment, never from this client's SSH table.
  const folderHost = parseExecutionHostId(removalHostId)
  const folderConnectionId = folderHost?.kind === 'ssh' ? folderHost.targetId : null
  const remove = async () => {
    assertWorkspaceNotHeldForRemoval(removalTarget.id)
    const assertCurrent = folderArchiveTarget
      ? folderRepoArchiveGuard(store, removalTarget.id, removalTarget.repoId, folderArchiveTarget)
      : undefined
    const meta = removalHostId
      ? resolveWorktreeRemovalMetadata(store, repo.id, removalTarget.id, removalHostId)
      : undefined
    await assertSidebarCurrent?.()
    const archive = await runApprovedFolderArchiveHook({
      repo: assertCurrent?.() ?? repo,
      workspace: {
        id: removalTarget.id,
        name: meta?.displayName ?? repo.displayName,
        path: repo.path,
        portBlock: meta?.portBlock
      },
      approvedHash: approvedFolderArchiveHash,
      allowFailure: allowFailedArchiveHook,
      assertCurrent,
      assertBeforeArchive: assertSidebarCurrent
    })
    assertCurrent?.()
    await teardownFolderWorkspacePtys(
      {
        runtime,
        getLocalProvider: () => runtime.getLocalProvider(),
        onPtyStopped: runtime.onPtyStopped
      },
      removalTarget.id,
      folderConnectionId
    )
    await assertSidebarCurrent?.()
    assertWorkspaceNotHeldForRemoval(removalTarget.id)
    await removeFolderWorkspaceSetupRunner(removalTarget.id)
    await assertSidebarCurrent?.()
    assertCurrent?.()
    assertWorkspaceNotHeldForRemoval(removalTarget.id)
    runtime.removeWorktreeMetadataAndHistory(store, removalTarget.id, removalHostId)
    runtime.preservedBranchCleanup.delete(removalTarget.id, cleanupHostId)
    runtime.invalidateResolvedWorktreeCache()
    runtime.notifyWorktreesChanged(repo.id)
    return archive
  }
  return removalHostId === LOCAL_EXECUTION_HOST_ID
    ? runSerializedWorktreeRemovalAcceptance(repo.path, remove)
    : remove()
}
