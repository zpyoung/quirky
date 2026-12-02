import type React from 'react'
import { AgentTypeIcon } from '@/lib/agent-type-icon'
import { ChatProviderIcon } from '@/lib/agent-catalog'
import { isChatRowAgentIdentity, type RowAgentIdentity } from './worktree-agent-row-type'

/** The icon beside a status row's agent: Chat with an engine badge, or the agent's own icon. */
export function RowAgentIdentityIcon({
  identity,
  size
}: {
  identity: RowAgentIdentity | null | undefined
  size?: number
}): React.JSX.Element {
  if (identity && isChatRowAgentIdentity(identity)) {
    return <ChatProviderIcon engine={identity.engine} size={size} />
  }
  return <AgentTypeIcon agentType={identity} size={size} />
}
