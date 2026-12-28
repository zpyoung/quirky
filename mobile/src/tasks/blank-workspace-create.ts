import type { TuiAgent } from '../../../src/shared/tui-agent'
import { PI_BOLT_AGENT_ID } from '../../../src/shared/plugins/pi-bolt-agent-id'
import type { RpcClient } from '../transport/rpc-client'
import { createWorktreeWithNameRetry, type WorktreeCreateResult } from './worktree-create-retry'
import type { WorktreeCreateAgentLaunch } from './agent-launch-request'
import type { WorktreeCreateIdempotencyProbe } from './worktree-create-idempotency-policy'
import {
  startupAgentCreateFields,
  type WorkspaceCreateParams,
  type WorkspaceCreateSetupDecision
} from './workspace-create-params'

// The blank/named create path, extracted from NewWorktreeModal so the modal keeps
// only the UI-coupled setup-trust flow. Assembles worktree.create params and
// applies the shared name-collision retry.
export async function createBlankWorkspace(args: {
  client: RpcClient
  repoId: string
  baseName: string
  createdWithAgentId: TuiAgent | undefined
  /** The canonical Pi-Bolt chat: launched through agent.launch as a chat, never a terminal. */
  piBolt?: { sessionOptions?: Record<string, string> }
  comment: string | undefined
  tags?: readonly string[]
  setupDecision: WorkspaceCreateSetupDecision
  /** True when `baseName` is a generated creature name rather than one the user typed; only then
   *  may the host retire it. */
  nameWasGenerated: boolean
  worktreeCreateIdempotency: WorktreeCreateIdempotencyProbe
  /** Whether the host can settle the surface itself; false keeps the agent-first create. */
  agentLaunchSupported: WorktreeCreateAgentLaunch['supported']
}): Promise<WorktreeCreateResult> {
  const agentLaunch: WorktreeCreateAgentLaunch | undefined = args.piBolt
    ? {
        agent: PI_BOLT_AGENT_ID,
        surface: 'chat',
        ...(args.piBolt.sessionOptions ? { sessionOptions: args.piBolt.sessionOptions } : {}),
        supported: args.agentLaunchSupported
      }
    : args.createdWithAgentId
      ? { agent: args.createdWithAgentId, supported: args.agentLaunchSupported }
      : undefined
  return createWorktreeWithNameRetry({
    client: args.client,
    baseName: args.baseName,
    nameWasGenerated: args.nameWasGenerated,
    tags: args.tags,
    worktreeCreateIdempotency: args.worktreeCreateIdempotency,
    ...(agentLaunch ? { agentLaunch } : {}),
    buildParams: (name) => {
      const params: WorkspaceCreateParams = {
        repo: `id:${args.repoId}`,
        setupDecision: args.setupDecision,
        name,
        ...(args.nameWasGenerated
          ? { displayNameKind: 'generated' as const }
          : { displayName: args.baseName, displayNameKind: 'user' as const }),
        ...(args.nameWasGenerated ? { nameWasGenerated: true } : {}),
        ...startupAgentCreateFields(args.piBolt ? undefined : args.createdWithAgentId)
      }
      if (args.comment) {
        params.comment = args.comment
      }
      return params
    }
  })
}
