import { isChatProviderAgent } from '../shared/chat-provider'
import type { RuntimeWorktreeAgentRow } from '../shared/runtime-types'
import { formatCliChatLabel } from './chat-engine-label'

/** `  chat (claude)` for each distinct chat engine in a `worktree ps` line; '' when no row is a chat. */
export function formatWorktreePsChatIdentity(
  agents: readonly RuntimeWorktreeAgentRow[] | undefined
): string {
  const labels = new Set<string>()
  for (const agent of agents ?? []) {
    if (isChatProviderAgent(agent.agentType)) {
      labels.add(formatCliChatLabel(agent.engine))
    }
  }
  return labels.size === 0 ? '' : `  ${[...labels].join(', ')}`
}
