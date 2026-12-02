import type { AgentType } from '../../../../../shared/agent-status-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { useStructuredAgentSessionStatusSummary } from '@/components/native-chat/StructuredAgentSessionStatusBridge'

/**
 * The harness the chat runs on now. A switch changes it while the tab keeps the one it was opened
 * with, so the host's status for the session wins, and `tabAgent` stands in until the first status.
 */
export function useLiveChatAgent(
  sessionId: string,
  target: RuntimeClientTarget,
  tabAgent: AgentType
): AgentType {
  const { summary } = useStructuredAgentSessionStatusSummary(sessionId, target)
  return summary?.agent ?? tabAgent
}
