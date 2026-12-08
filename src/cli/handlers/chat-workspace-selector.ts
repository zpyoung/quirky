import { resolveCurrentAgentWorkspaceSelector } from '../agent-workspace-selector'
import type { HandlerContext } from '../dispatch'
import { getRequiredStringFlag } from '../flags'
import { getRequiredWorktreeSelector } from '../selectors'

export async function resolveWorkspaceSelector(ctx: HandlerContext): Promise<string> {
  const value = getRequiredStringFlag(ctx.flags, 'workspace')
  return value === 'current' || value === 'active'
    ? resolveCurrentAgentWorkspaceSelector(ctx.cwd, ctx.client)
    : getRequiredWorktreeSelector(ctx.flags, 'workspace', ctx.cwd, ctx.client)
}

/** The workspace id `--workspace` names, or undefined when the flag is absent. */
export async function resolveWorkspaceIdFlag(ctx: HandlerContext): Promise<string | undefined> {
  const selector = ctx.flags.has('workspace') ? await resolveWorkspaceSelector(ctx) : undefined
  if (selector === undefined || selector.startsWith('id:')) {
    return selector?.slice('id:'.length)
  }
  const shown = await ctx.client.call<{ worktree: { id: string } }>('worktree.show', {
    worktree: selector
  })
  return shown.result.worktree.id
}
