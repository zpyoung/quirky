import {
  WorkspaceCleanupPreviewParams,
  WorkspaceCleanupReportUnsavedEditorsParams,
  WorkspaceCleanupRunNowParams
} from '../../../../shared/rpc-contract/workspace-cleanup-runner-params'
import { WorkspaceCleanupScanParams } from '../../../../shared/rpc-contract/workspace-cleanup-scan-params'
import { ensureWorkspaceCleanupRunner } from '../../../workspace-cleanup-runner-registry'
import { reportClientUnsavedEditors } from '../../../workspace-cleanup-client-unsaved-editors'
import { defineMethod } from '../core'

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
    handler: (params, { runtime, connectionId, pairedDeviceId, signal }) => {
      // Socket-scoped: without a live connection nothing would clear the report.
      if (!connectionId || signal?.aborted) {
        return { recorded: false }
      }
      reportClientUnsavedEditors(
        runtime,
        connectionId,
        params.reporterId ?? '',
        params.worktreeIds,
        pairedDeviceId
      )
      return { recorded: true }
    }
  })
]
