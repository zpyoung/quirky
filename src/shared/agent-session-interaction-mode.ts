export const AGENT_SESSION_INTERACTION_MODE_OPTION_ID = 'interactionMode'
export const AGENT_SESSION_INTERACTION_MODES = ['default', 'plan'] as const
export type AgentSessionInteractionMode = (typeof AGENT_SESSION_INTERACTION_MODES)[number]

export function isAgentSessionInteractionMode(
  value: unknown
): value is AgentSessionInteractionMode {
  return value === 'default' || value === 'plan'
}

// Used only to show the control before a session answers or on a host that predates it.
export function agentOffersInteractionMode(agent: string): boolean {
  return agent === 'claude' || agent === 'codex' || agent === 'opencode' || agent === 'opencode2'
}
