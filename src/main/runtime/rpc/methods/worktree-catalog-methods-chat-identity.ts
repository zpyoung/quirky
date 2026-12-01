import { CHAT_PROVIDER_ID } from '../../../../shared/chat-provider'
import { CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY } from '../../../../shared/agent-session-runtime-capabilities'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsResult
} from '../../../../shared/runtime-worktree-contracts'
import type { RpcContext } from '../core'

export function readerRendersChatProviderIdentity(
  context: Pick<RpcContext, 'clientCapabilities'>,
  requestOptIn: boolean | undefined
): boolean {
  return (
    requestOptIn === true ||
    context.clientCapabilities?.includes(CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY) === true
  )
}

function projectRow(row: RuntimeWorktreeAgentRow, optedIn: boolean): RuntimeWorktreeAgentRow {
  if (row.chatProvider === undefined && row.engine === undefined && row.model === undefined) {
    return row
  }
  if (optedIn && row.chatProvider === true && row.engine !== undefined) {
    return { ...row, agentType: CHAT_PROVIDER_ID }
  }
  const { chatProvider: _chatProvider, engine: _engine, model: _model, ...engineRow } = row
  return engineRow
}

/**
 * Rewrites chat rows for one reader: a reader that renders Chat sees `agentType: 'chat'` with the
 * engine beside it, every other reader keeps seeing the engine as the agent.
 */
export function projectWorktreePsChatIdentity<T extends RuntimeWorktreePsResult>(
  result: T,
  optedIn: boolean
): T {
  let changed = false
  const worktrees = result.worktrees.map((worktree) => {
    const agents = worktree.agents.map((row) => projectRow(row, optedIn))
    if (agents.every((row, index) => row === worktree.agents[index])) {
      return worktree
    }
    changed = true
    return { ...worktree, agents }
  })
  return changed ? { ...result, worktrees } : result
}
