import { z } from 'zod'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import type { AvatarRpcPort } from './avatar-rpc-port'

const WORKTREE_PS = z.looseObject({
  worktrees: z.array(
    z.looseObject({
      worktreeId: z.string(),
      path: z.string(),
      agents: z.array(z.looseObject({ paneKey: z.string() })).optional()
    })
  )
})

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
