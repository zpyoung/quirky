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
import { getExplicitWorktreeIdSelector } from '../../runtime-worktree-selection'
import { resolvePairedCallerHostId } from './paired-caller-host-id'

/** The cleanup runner of the host that owns the repos; clients merge hosts themselves. */
export const WORKSPACE_CLEANUP_METHODS = [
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
