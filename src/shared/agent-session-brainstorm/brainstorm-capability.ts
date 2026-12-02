/** A host serving `agentSession.brainstorm.*` and the `brainstorm-step` and `brainstorm-state`
 *  journal items. A client without it receives a status row in place of both kinds. */
export const AGENT_SESSION_BRAINSTORM_CAPABILITY = 'agent-session.brainstorm.v1' as const

/** A phone that renders a mock-review's mock in a sealed interactive frame; without it the phone
 *  offers "Open on desktop" for that step. */
export const BRAINSTORM_MOBILE_INTERACTIVE_MOCK_CAPABILITY =
  'agent-session.brainstorm-mock-frame.v1' as const
