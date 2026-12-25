import { listEnvironments } from '../../../../shared/runtime-environment-store'
import {
  WorkspaceViewShowParams,
  WorkspaceViewWorktreesParams
} from '../../../../shared/rpc-contract/workspace-view-params'
import type {
  WorkspaceViewListResult,
  WorkspaceViewShowResult,
  WorkspaceViewSummary,
  WorkspaceViewWorktreesResult
} from '../../../../shared/workspace-view/workspace-view-listing'
import { getAppEnvironment } from '../../../../shared/app-environment'
import { snapshotPendingWorktreeRemovals } from '../../../worktree-removal-listing'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import {
  buildWorkspaceViewCatalog,
  selectWorkspaceView
} from '../../workspace-views/workspace-view-catalog'
import { listWorkspaceViewWorktrees } from '../../workspace-views/workspace-view-worktrees'
import { defineMethod } from '../core'
import { projectWorktreeListRemovals } from '../worktree-removal-marker-projection'
import { supportsWorktreeVisibilitySourceDefaults } from '../worktree-visibility-client-capability'

// An unreadable server list proves nothing, so a missing tag is then never called deleted.
function hasPairedServers(): boolean {
  try {
    return listEnvironments(getAppEnvironment().getPath('userData')).length > 0
  } catch {
    return true
  }
}

function readViews(
  runtime: Pick<QuirkyRuntimeService, 'getUIState' | 'listWorktreeTags'>
): WorkspaceViewSummary[] {
  return buildWorkspaceViewCatalog({
    ui: runtime.getUIState(),
    hostTagNames: runtime.listWorktreeTags().map((tag) => tag.name),
    tagsMayLiveElsewhere: hasPairedServers()
  })
}

/** Read-only: resolving a view never changes what any window or phone shows. */
export const WORKSPACE_VIEW_METHODS = [
  defineMethod({
    name: 'workspaceView.list',
    permission: 'workspace',
    params: null,
    handler: (_params, { runtime }): WorkspaceViewListResult => ({ views: readViews(runtime) })
  }),
  defineMethod({
    name: 'workspaceView.show',
    permission: 'workspace',
    params: WorkspaceViewShowParams,
    handler: (params, { runtime }): WorkspaceViewShowResult => ({
      view: selectWorkspaceView(readViews(runtime), params.view)
    })
  }),
  // Why not a `worktree.list` param: an older host would drop it and answer with every worktree.
  defineMethod({
    name: 'workspaceView.worktrees',
    permission: 'workspace',
    params: WorkspaceViewWorktreesParams,
    handler: async (params, context): Promise<WorkspaceViewWorktreesResult> => {
      const pendingAtScan = snapshotPendingWorktreeRemovals()
      return projectWorktreeListRemovals(
        await listWorkspaceViewWorktrees(
          context.runtime,
          selectWorkspaceView(readViews(context.runtime), params.view),
          {
            repo: params.repo,
            limit: params.limit,
            sourceDefaultsSupported: supportsWorktreeVisibilitySourceDefaults(context)
          }
        ),
        context,
        pendingAtScan
      )
    }
  })
]
