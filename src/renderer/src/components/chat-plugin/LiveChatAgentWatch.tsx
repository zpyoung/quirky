import { useLayoutEffect } from 'react'
import type { AgentType } from '../../../../shared/agent-status-types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { useLiveChatAgent } from '../chat/session/use-live-chat-agent'

/** Tells the slot which agent a chat runs on now. A component, so it asks only when mounted. */
export function LiveChatAgentWatch({
  sessionId,
  target,
  tabAgent,
  onAgent
}: {
  sessionId: string
  target: RuntimeClientTarget
  tabAgent: AgentType
  onAgent: (live: { sessionId: string; agent: AgentType }) => void
}): null {
  const agent = useLiveChatAgent(sessionId, target, tabAgent)
  useLayoutEffect(() => onAgent({ sessionId, agent }), [sessionId, agent, onAgent])
  return null
}
