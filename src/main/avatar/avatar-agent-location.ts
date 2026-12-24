import { z } from 'zod'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import type { AvatarRpcPort } from './avatar-rpc-port'
import type { AgentTarget } from '../../shared/avatar/avatar-agent-contract'

const WORKTREE_PS = z.looseObject({
  worktrees: z.array(
    z.looseObject({
      worktreeId: z.string(),
      path: z.string(),
      agents: z.array(z.looseObject({ paneKey: z.string() })).optional()
    })
  )
})

const TERMINALS = z.looseObject({
  terminals: z.array(z.looseObject({ handle: z.string(), worktreeId: z.string() }))
})

/** Resolves an agent message's workspace on its owning host; unknown locations grant no scope. */
export async function agentWorktreeId(
  rpc: AvatarRpcPort,
  hostId: string,
  target: AgentTarget
): Promise<string | null> {
  if (target.kind === 'chat') {
    return (await chatWorktree(rpc, hostId, target.sessionId))?.worktreeId ?? null
  }
  if (target.kind === 'terminal') {
    try {
      const result = TERMINALS.parse(
        await rpc.call(hostId, 'terminal.list', {
          handles: [target.handle],
          includePreview: false
        })
      )
      const matches = result.terminals.filter((terminal) => terminal.handle === target.handle)
      return matches.length === 1 ? matches[0].worktreeId : null
    } catch {
      return null
    }
  }
  return null
}

/**
 * The worktree a chat runs in and where it sits on disk, read from the host's own listing, or null
 * when the host doesn't list the chat: a rule scoped to a repo then can't apply to it.
 */
export async function chatWorktree(
  rpc: AvatarRpcPort,
  hostId: string,
  sessionId: string
): Promise<{ worktreeId: string; path: string } | null> {
  let parsed: ReturnType<typeof WORKTREE_PS.safeParse>
  try {
    parsed = WORKTREE_PS.safeParse(await rpc.call(hostId, 'worktree.ps', {}))
  } catch {
    return null
  }
  if (!parsed.success) {
    return null
  }
  const paneKey = structuredAgentSessionPaneKey(structuredAgentSessionTabId(sessionId), sessionId)
  const row = parsed.data.worktrees.find((candidate) =>
    (candidate.agents ?? []).some((agent) => agent.paneKey === paneKey)
  )
  return row === undefined ? null : { worktreeId: row.worktreeId, path: row.path }
}
