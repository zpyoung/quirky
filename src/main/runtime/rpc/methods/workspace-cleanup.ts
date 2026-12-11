import {
  WorkspaceCleanupPreviewParams,
  WorkspaceCleanupRemoveReviewedParams,
  WorkspaceCleanupReportUnsavedEditorsParams,
  WorkspaceCleanupRunNowParams
} from '../../../../shared/rpc-contract/workspace-cleanup-runner-params'
import { WorkspaceCleanupScanParams } from '../../../../shared/rpc-contract/workspace-cleanup-scan-params'
import { ensureWorkspaceCleanupRunner } from '../../../workspace-cleanup-runner-registry'
import { reportClientUnsavedEditors } from '../../../workspace-cleanup-client-unsaved-editors'
import { defineMethod, InvalidArgumentError } from '../core'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import { getLocalWorktreeCatalogVersion } from '../../../local-worktree-scan-generation'
import { FOLDER_ARCHIVE_REVIEW_CHANGED } from '../../../../shared/rpc-contract/folder-archive-review'
import { getExplicitWorktreeIdSelector } from '../../runtime-worktree-selection'
import { resolvePairedCallerHostId } from './paired-caller-host-id'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import {
  SidebarRemovalReviewParams,
  SidebarRemovalCommitParams
} from '../../../../shared/rpc-contract/sidebar-removal-review'

/** The cleanup runner of the host that owns the repos; clients merge hosts themselves. */
export const WORKSPACE_CLEANUP_METHODS = [
  defineMethod({
    name: 'workspaceCleanup.reviewSidebarRemoval',
    permission: 'workspace',
    params: SidebarRemovalReviewParams,
    handler: (params, { runtime, clientKind }) => {
      if (clientKind === 'mobile') {
        throw new InvalidArgumentError('Review this workspace from the desktop sidebar.')
      }
      return runtime.reviewSidebarRemoval(params.workspaceId)
    }
  }),
  defineMethod({
    name: 'workspaceCleanup.commitSidebarRemoval',
    permission: 'workspace',
    params: SidebarRemovalCommitParams,
    handler: async ({ workspaceId, receipt, ...options }, { runtime, clientKind }) => {
      if (clientKind === 'mobile') {
        throw new InvalidArgumentError('Review this workspace from the desktop sidebar.')
      }
      if (Boolean(options.approvedFolderArchiveHash) !== Boolean(options.folderArchiveTarget)) {
        throw new InvalidArgumentError(FOLDER_ARCHIVE_REVIEW_CHANGED)
      }
      const scope = parseWorkspaceKey(workspaceId)
      if (scope?.type === 'folder') {
        return runtime.deleteFolderWorkspace(scope.folderWorkspaceId, {
          sidebarRemovalReceipt: receipt,
          approvedArchiveHash: options.approvedFolderArchiveHash,
          folderArchiveTarget: options.folderArchiveTarget
        })
      }
      const repoId = splitWorktreeId(workspaceId)?.repoId
      if (!repoId) {
        throw new InvalidArgumentError('Invalid workspace identity')
      }
      const result = await runtime.removeManagedWorktree(`id:${workspaceId}`, {
        ...options,
        hostId: LOCAL_EXECUTION_HOST_ID,
        sidebarRemovalReceipt: receipt,
        waitForBackgroundRemoval: true
      })
      return { ...result, catalogVersion: getLocalWorktreeCatalogVersion(repoId) }
    }
  }),
  defineMethod({
    name: 'workspaceCleanup.scan',
    permission: 'workspace',
    params: WorkspaceCleanupScanParams,
    handler: async (params, { runtime, signal }) =>
      (await ensureWorkspaceCleanupRunner(runtime)).scan(params, { signal })
  }),
  defineMethod({
    // A separate method prevents older peers from silently stripping the receipt from worktree.rm.
    name: 'workspaceCleanup.removeReviewed',
    permission: 'workspace',
    params: WorkspaceCleanupRemoveReviewedParams,
    handler: async (params, { runtime, clientKind }) => {
      const id = getExplicitWorktreeIdSelector(params.worktree)
      const repoId = id && splitWorktreeId(id)?.repoId
      if (clientKind === 'mobile' || !repoId) {
        throw new InvalidArgumentError('Review and remove this workspace from desktop cleanup.')
      }
      const hostId =
        resolvePairedCallerHostId(() => runtime.listRepos(), params.worktree, params.hostId) ??
        LOCAL_EXECUTION_HOST_ID
      const result = await runtime.removeManagedWorktree(params.worktree, {
        hostId,
        workspaceCleanupReceipt: params.receipt,
        force: params.force === true,
        runHooks: params.runHooks === true,
        approvedArchiveHash: params.approvedArchiveHash,
        waitForBackgroundRemoval: true
      })
      return { ...result, catalogVersion: getLocalWorktreeCatalogVersion(repoId) }
    }
  }),
  defineMethod({
    name: 'workspaceCleanup.getCachedScan',
    permission: 'workspace',
    params: null,
    handler: async (_params, { runtime }) =>
      (await ensureWorkspaceCleanupRunner(runtime)).readCachedScan()
  }),
  defineMethod({
    name: 'workspaceCleanup.preview',
    permission: 'workspace',
    params: WorkspaceCleanupPreviewParams,
    handler: async (params, { runtime }) =>
      (await ensureWorkspaceCleanupRunner(runtime)).preview(params.rules)
  }),
  defineMethod({
    name: 'workspaceCleanup.runNow',
    permission: 'workspace',
    params: WorkspaceCleanupRunNowParams,
    handler: async (params, { runtime }) =>
      (await ensureWorkspaceCleanupRunner(runtime)).runNow(params.trigger ?? 'run-now')
  }),
  defineMethod({
    name: 'workspaceCleanup.report',
    permission: 'workspace',
    params: null,
    handler: async (_params, { runtime }) => (await ensureWorkspaceCleanupRunner(runtime)).report()
  }),
  defineMethod({
    name: 'workspaceCleanup.reportUnsavedEditors',
    permission: 'workspace',
    params: WorkspaceCleanupReportUnsavedEditorsParams,
    handler: (params, { runtime, connectionId, signal }) => {
      // Socket-scoped: without a live connection nothing would clear the report.
      if (!connectionId || signal?.aborted) {
        return { recorded: false }
      }
      reportClientUnsavedEditors(runtime, connectionId, params.reporterId ?? '', params.worktreeIds)
      return { recorded: true }
    }
  })
]
