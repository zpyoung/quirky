import type { WorkspaceViewSummary } from '../shared/workspace-view/workspace-view-listing'
import type { HandlerContext } from './dispatch'
import { RuntimeClientError, type RuntimeRpcSuccess } from './runtime-client'

type WorkspaceViewMethod = 'workspaceView.list' | 'workspaceView.show' | 'workspaceView.worktrees'

// Why: hosts from before saved views return a bare method_not_found, which reads as a Quirky bug.
export async function callWorkspaceView<TResult>(
  client: HandlerContext['client'],
  method: WorkspaceViewMethod,
  params?: unknown
): Promise<RuntimeRpcSuccess<TResult>> {
  try {
    return await client.call<TResult>(method, params)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Quirky host does not support saved views yet. Update Quirky on the execution host.'
      )
    }
    throw error
  }
}

/** What the view's tag filter could not apply here; empty when every tag was found. */
export function describeMissingViewTags(
  view: Pick<WorkspaceViewSummary, 'name' | 'deletedTags' | 'unresolvedTags'>
): string[] {
  return [
    ...(view.deletedTags.length
      ? [`"${view.name}" ignores deleted tags: ${view.deletedTags.join(', ')}`]
      : []),
    ...(view.unresolvedTags.length
      ? [
          `"${view.name}" filters by tags this host does not have: ${view.unresolvedTags.join(', ')}. They may be deleted or on a paired server.`
        ]
      : [])
  ]
}
