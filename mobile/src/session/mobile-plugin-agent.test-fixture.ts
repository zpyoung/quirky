import type { AgentSessionRegisteredAgent } from '../../../src/shared/agent-session-registered-agents'

/** One `agentSession.agents` row as the decoder hands it on. */
export function pluginAgentRow(
  agent: string,
  extra: Partial<AgentSessionRegisteredAgent> = {}
): AgentSessionRegisteredAgent {
  return {
    agent,
    capabilities: {
      rewind: false,
      compact: false,
      contextUsage: false,
      imagePrompts: false,
      steering: 'queue',
      approvalEnforcement: 'quirky'
    },
    ...extra
  }
}
