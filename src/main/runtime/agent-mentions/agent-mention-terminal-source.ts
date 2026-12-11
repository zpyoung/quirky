// The hook terminal (PTY) agents join @mentions through. Whoever owns PTY agents registers a source:
// it lists which terminals run an agent and types a ping's text into one. Handles, routing and the
// loop guard stay with the mention directory, so a terminal agent is pinged exactly like a chat.

export type AgentMentionTerminalAgent = {
  terminalHandle: string
  paneKey?: string
  owner?: { key: string; persisted: boolean }
  agent: string | null
  name: string | null
  workspaceId: string | null
}

export type AgentMentionTerminalDelivery = 'accepted' | 'pending'

/** What became of a ping `deliver` answered `pending` for: typed in later, or dropped unsent. */
export type AgentMentionTerminalFate = 'accepted' | 'dropped'

export type AgentMentionTerminalSource = {
  list(): readonly AgentMentionTerminalAgent[]
  /** Types `text` (already the full turn text) into the terminal's agent as a prompt. */
  deliver(input: {
    terminalHandle: string
    text: string
    pingId: string
    /** Called at most once, only after a `pending` answer, when the held ping settles. */
    onSettled?: (fate: AgentMentionTerminalFate) => void
  }): Promise<AgentMentionTerminalDelivery>
}

let registered: AgentMentionTerminalSource | null = null

/** Returns the unregister function; registering again replaces the earlier source. */
export function registerAgentMentionTerminalSource(source: AgentMentionTerminalSource): () => void {
  registered = source
  return () => {
    if (registered === source) {
      registered = null
    }
  }
}

export function agentMentionTerminalSource(): AgentMentionTerminalSource | null {
  return registered
}
