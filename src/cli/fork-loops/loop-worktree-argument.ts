import type { HandlerContext } from '../dispatch'
import { resolveHeimdallWorkspaceSelector } from '../fork-heimdall/watcher-row'

export async function resolveLoopWorktreeId(
  context: HandlerContext,
  requested: string
): Promise<string> {
  const selector = await resolveHeimdallWorkspaceSelector(requested, context.cwd, context.client)
  const response = await context.client.call<{ worktree: { id: string } }>('worktree.show', {
    worktree: selector
  })
  return response.result.worktree.id
}
