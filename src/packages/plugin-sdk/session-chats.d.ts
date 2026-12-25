/** Chats a plugin starts and reads. Requires sessions.chats@1. */
export type SessionChatsContext = {
  /** Starts a chat without a tab, or refuses: it never starts a terminal. */
  startChat(input: {
    operationId: string
    projectKey: string
    workspaceId: string
    hostId?: string
    agent: string
    model?: string | null
    effort?: string | null
    title?: string
    systemPrompt?: string
    prompt: string
    leaseId?: string
  }): Promise<
    | {
        status: 'started'
        sessionId: string
        agent: string
        model: string | null
        startedAt: string
        /** Set when the agent never received its prompt. */
        promptDelivered?: false
      }
    | { status: 'refused'; code: string; reason: string }
  >
  /** Reads a chat that `startChat` started for this plugin. */
  readChat(input: { projectKey: string; sessionId: string }): Promise<
    | { found: false }
    | {
        found: true
        /** `working` covers work the agent left running. `unverifiable` never means it ended. */
        state: 'starting' | 'working' | 'waiting' | 'idle' | 'ended' | 'unverifiable'
        /** True only with proof that the process is gone. */
        agentEnded: boolean
        startedAt: string
        endedAt: string | null
        model: string | null
        /** The mode the person chose, or `agent-default` for an agent whose chats offer none. */
        permissionMode: string
        cost: {
          micros: number | null
          currency: 'USD' | null
          quality: 'reported' | 'estimated' | 'partial' | 'unavailable'
          /** False while a turn runs or its cost may be missing. */
          isComplete: boolean
        }
        /** Something besides the first prompt was sent, so the work isn't that prompt's alone. */
        hasOtherMessages: boolean
      }
  >
}
