import { z } from 'zod'
import { isPluginAgentId } from '../plugins/plugin-agent-id'
import { AgentIdArg, AskBeforeCommands, NonEmpty, PromptArg } from './avatar-verb-arg-schemas'

export const WorktreeCreateArgs = z
  .object({
    repo: NonEmpty,
    agent: AgentIdArg,
    prompt: PromptArg.optional(),
    name: NonEmpty.optional(),
    displayName: NonEmpty.optional(),
    baseBranch: NonEmpty.optional(),
    /** An existing branch to check out, such as a pull request's head branch. */
    branch: NonEmpty.optional(),
    linkedPR: z.number().int().positive().optional(),
    permissionMode: AskBeforeCommands.arg.optional()
  })
  .strict()

type WorktreeCreateRouteParams = Record<string, unknown> & {
  prompt?: { text: string; delivery: 'submit' }
  startupPrompt?: string
}

/**
 * Sends a terminal agent's new worktree through `worktree.create`, and a plugin agent's through the
 * `agent.launch` that creates it, because a startup terminal can't run a plugin agent.
 */
export function worktreeCreateRoute(args: z.infer<typeof WorktreeCreateArgs>): {
  method: string
  params: WorktreeCreateRouteParams
} {
  const create = {
    repo: args.repo,
    name: args.name,
    displayName: args.displayName,
    baseBranch: args.baseBranch,
    ...(args.branch === undefined
      ? {}
      : { branchNameOverride: args.branch, branchIntent: 'reuse' as const }),
    ...(args.linkedPR === undefined ? {} : { linkedPR: args.linkedPR })
  }
  if (isPluginAgentId(args.agent)) {
    return {
      method: 'agent.launch',
      params: {
        agent: args.agent,
        surface: 'chat' as const,
        target: { kind: 'create-worktree' as const, create },
        ...(args.prompt === undefined
          ? {}
          : { prompt: { text: args.prompt, delivery: 'submit' as const } }),
        ...AskBeforeCommands.session(args.permissionMode),
        presentation: 'background' as const
      }
    }
  }
  return {
    method: 'worktree.create',
    params: {
      ...create,
      startupAgent: args.agent,
      startupPrompt: args.prompt,
      ...AskBeforeCommands.startup(args.permissionMode)
    }
  }
}
