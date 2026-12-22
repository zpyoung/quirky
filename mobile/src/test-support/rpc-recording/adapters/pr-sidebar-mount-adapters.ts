import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import type { PrSidebarLoadDeps } from '../../../session/mobile-pr-sidebar-state'
import { actionTable } from '../action-table'

const WORKTREE = 'repo-9::/w'
const BRANCH = 'feature'

/** A refused checks leg must stay `ready` with `checksError`. */
export function prSidebarMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'session.pr-sidebar': ({ client }) => {
      const reads = modules.load<typeof import('../../../session/github-pr-rpc')>(
        'mobile/src/session/github-pr-rpc.ts'
      )
      const link = modules.load<typeof import('../../../source-control/mobile-pr-link')>(
        'mobile/src/source-control/mobile-pr-link.ts'
      )
      const sidebar = modules.load<typeof import('../../../session/mobile-pr-sidebar-state')>(
        'mobile/src/session/mobile-pr-sidebar-state.ts'
      )
      // The controller's own wiring: every dep is the product read, bound to the scripted client.
      const deps: PrSidebarLoadDeps = {
        fetchForBranch: (worktreeId, args) =>
          reads.fetchHostedReviewForBranch(client, worktreeId, args),
        fetchWorktreeLinkedPR: (worktreeId) => link.fetchWorktreeLinkedPR(client, worktreeId),
        fetchPRForBranch: (worktreeId, args) => reads.fetchPRForBranch(client, worktreeId, args),
        fetchWorkItemDetails: (worktreeId, args) =>
          reads.fetchWorkItemDetails(client, worktreeId, args),
        fetchPRChecks: (worktreeId, args) => reads.fetchPRChecks(client, worktreeId, args)
      }
      let state: unknown = 'unloaded'
      return {
        action: actionTable('pr sidebar action', {
          load: () =>
            sidebar
              .loadPrSidebarData(deps, { worktreeId: WORKTREE, branch: BRANCH })
              .then((next) => {
                state = next
                return next
              })
        }),
        state: () => state,
        dispose: () => {}
      }
    }
  }
}
