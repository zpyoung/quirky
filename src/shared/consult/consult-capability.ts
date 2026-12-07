/** A client that draws the `peer-card`, `debate-round` and `open-point` journal items. Declared by
 *  clients only; a client without it receives a status row in place of each. */
export const AGENT_SESSION_CONSULT_ITEMS_CAPABILITY = 'agent-session.consult-items.v1' as const

/** A host serving `agentSession.consult.*`. Without it the composer hides `/debate` and `@@`, and
 *  `quirky consult` exits `incompatible_runtime`. */
export const AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY = 'agent-session.consult.v1' as const
