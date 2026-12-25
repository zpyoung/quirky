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
    /** Set one or both. Requires sessions.limits@1. */
    limits?: { costMicros?: number; activeMs?: number }
    /**
     * Starts the agent without the person's own settings and keys, apart from the agent's own
     * sign-in, or refuses with `access_unsupported`. Not a wall: the agent is the same macOS user.
     * Requires sessions.isolated@1.
     */
    isolation?: 'no-personal-settings'
    /**
     * Gives the agent only tools that read (`accessSupport().readOnlyTools`), for files of its own
     * folder, at every start, or refuses with `access_unsupported`. Always isolated too. It asks
     * nobody: everything else is denied at once. Not a wall, and not proven yet with a signed-in
     * Claude: see `accessSupport().filesOutsideWorkspace`. An agent that turns out to have another
     * tool has already started: Quirky then closes the chat, and `readChat` says so in `refusal`.
     * Requires sessions.readOnly@1.
     */
    access?: 'read-only'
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
  /**
   * Sends one more message in a chat that `startChat` started for this plugin, and starts its agent
   * again in its saved conversation if it ended, or refuses with `conversation_lost`. Not proven yet
   * with a signed-in agent. Never answers a question. Requires sessions.continue@1.
   */
  continueChat(input: {
    operationId: string
    projectKey: string
    sessionId: string
    prompt: string
    leaseId?: string
    /** A lower total for the whole chat, never a higher one. Requires sessions.limits@1. */
    costMicros?: number
  }): Promise<
    | {
        status: 'continued'
        sessionId: string
        /** Set on a repeat when the agent never received the message. */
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
        /** Null for a chat started without limits. */
        limits: {
          costMicros: number | null
          /** `between-replies`: the reply in progress is finished and paid. `none`: no cost limit. */
          costEnforcement: 'between-replies' | 'none'
          /** Epoch milliseconds, counted from the request. */
          deadlineAt: number | null
          endedBy: 'cost' | 'time' | 'app-closed' | null
          /** Known spend above the limit; null while the cost is unknown. */
          overrunMicros: number | null
        } | null
        /**
         * Set once Quirky closed the chat for good because its agent had other tools than `access`
         * allows. Part of an answer may be in the chat. Don't use it.
         */
        refusal?: { code: 'access_unsupported'; reason: string }
        /** Something besides the first prompt and `continueChat` messages was sent in the chat. */
        hasOtherMessages: boolean
      }
  >
  /**
   * Whether this host can start an agent isolated, or hold it to reading. Requires
   * sessions.isolated@1 or sessions.readOnly@1.
   */
  accessSupport(input: { projectKey: string; agent: string }): Promise<{
    isolated: boolean
    /** Null: Quirky can't hold this agent to tools that only read. */
    readOnlyTools: string[] | null
    /** `not-denied` until a signed-in Mac has shown that both the shell and the file tools obey. */
    filesOutsideWorkspace: 'denied' | 'not-denied'
    /** Why the agent can't be isolated or held to reading, or what about it isn't proven yet. */
    reason: string | null
  }>
}
