type SessionChatStartRefusal =
  | 'workspace_not_found'
  | 'lease_denied'
  | 'worker_cap_reached'
  | 'peer_offline'
  | 'agent_unavailable'
  | 'scope_denied'
  | 'launch_failed'
  | 'chat_unsupported'
  | 'limit_unsupported'
  | 'model_unpriced'
  | 'access_unsupported'
  | 'operation_reused'

type SessionChatContinueRefusal =
  | 'not_found'
  | 'not_ready'
  | 'limit_reached'
  | 'spend_unknown'
  | 'conversation_lost'
  | 'lease_denied'
  | 'peer_offline'
  | 'limit_raised'
  | 'access_unsupported'
  | 'operation_reused'
  | 'continue_failed'

/** The newest turn of a chat's agent, once it is over. */
type SessionChatTurn = {
  /** The `startChat` or `continueChat` call whose message it answers. Null for anyone else's. */
  operationId: string | null
  /** ISO time from the saved record. Null when the end was not recorded. */
  finishedAt: string | null
  /** The model the agent named in its own replies. Null when it named none. */
  model: string | null
}

/**
 * Chats a plugin starts and reads. Needs only `sessions@1` in `requires`: check
 * `context.contracts['sessions.chats'] === 1` before the first call, and the contract named beside
 * a field or method before you use that.
 */
export type SessionChatsContext = {
  /**
   * Starts a chat without a tab, or refuses: it never starts a terminal. A repeat of the operation
   * answers the chat the first call started, also after a restart and after the chat was stopped.
   * It refuses with `operation_reused` when it asks for something else.
   */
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
    /** Set one or both. Contract: sessions.limits@1. */
    limits?: { costMicros?: number; activeMs?: number }
    /**
     * Starts the agent without the person's own settings and keys, apart from the agent's own
     * sign-in, or refuses with `access_unsupported`. Not a wall: the agent is the same macOS user.
     * Contract: sessions.isolated@1.
     */
    isolation?: 'no-personal-settings'
    /**
     * Gives the agent only tools that read (`accessSupport().readOnlyTools`), for files of its own
     * folder, at every start, or refuses with `access_unsupported`. Always isolated too. It asks
     * nobody: everything else is denied at once. Not a wall, and not proven yet with a signed-in
     * Claude: see `accessSupport().filesOutsideWorkspace`. An agent that turns out to have another
     * tool has already started: Quirky then closes the chat, and `readChat` says so in `refusal`.
     * Contract: sessions.readOnly@1.
     */
    /**
     * A disposable write chat: the agent writes only inside a host-created folder for this
     * plugin, with no delivery route to the host, and refuses before dispatch on a remote
     * host, in any other workspace (a folder, a worktree or a real repository), without a
     * cost limit its agent process is metered by, or with Git data held outside that folder.
     * Always isolated too. Contract: sessions.restricted@1.
     */
    access?: 'read-only' | 'restricted'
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
    | { status: 'refused'; code: SessionChatStartRefusal; reason: string }
  >
  /**
   * Sends one more message in a chat that `startChat` started for this plugin, and starts its agent
   * again in its saved conversation if it ended, or refuses with `conversation_lost`. Not proven yet
   * with a signed-in agent. Never answers a question. Contract: sessions.continue@1.
   */
  continueChat(input: {
    operationId: string
    projectKey: string
    sessionId: string
    prompt: string
    leaseId?: string
    /** A lower total for the whole chat, never a higher one. Contract: sessions.limits@1. */
    costMicros?: number
  }): Promise<
    | {
        status: 'continued'
        sessionId: string
        /** Set on a repeat when the agent never received the message. */
        promptDelivered?: false
      }
    | { status: 'refused'; code: SessionChatContinueRefusal; reason: string }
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
        /** ISO time. */
        startedAt: string
        endedAt: string | null
        /**
         * The model the chat is set to: the one asked for, else the person's own default, or what a
         * person changed it to. `newestTurn.model` is the one the agent named.
         */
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
        /**
         * Null before the agent begins its first turn. `finishedAt` is null while it runs. `unknown`
         * means that nothing recorded how it ended, never that it worked.
         */
        newestTurn:
          | (SessionChatTurn & {
              outcome: 'running' | 'completed' | 'failed' | 'interrupted' | 'unknown'
            })
          | null
        /**
         * The plugin's newest message, when it never reached the agent. No answer will come for it,
         * and `cost.isComplete` may stay false.
         */
        undelivered: { operationId: string; reason: string } | null
        /** Something besides the first prompt and `continueChat` messages was sent in the chat. */
        hasOtherMessages: boolean
      }
  >
  /**
   * What the agent wrote last in its newest turn, also after `sessions.stop` and after a restart.
   * `reply` is null while the agent works, when that turn wrote nothing, and for a chat with a
   * `refusal`. Only for chats that `startChat` started for this plugin in this project.
   */
  readReply(input: { projectKey: string; sessionId: string }): Promise<
    | { found: false }
    | {
        found: true
        reply:
          | (SessionChatTurn & {
              /** At most 262144 bytes of UTF-8. */
              text: string
              /** False when `text` was cut, or its turn failed or was interrupted. */
              isComplete: boolean
              outcome: 'completed' | 'failed' | 'interrupted' | 'unknown'
            })
          | null
      }
  >
  /**
   * Whether this host can start an agent isolated, or hold it to reading. Contract:
   * sessions.isolated@1 or sessions.readOnly@1.
   */
  accessSupport(input: { projectKey: string; agent: string }): Promise<{
    isolated: boolean
    /** Null: Quirky can't hold this agent to tools that only read. */
    readOnlyTools: string[] | null
    /** `not-denied` until a signed-in Mac has shown that both the shell and the file tools obey. */
    filesOutsideWorkspace: 'denied' | 'not-denied'
    /**
     * Every tool the agent may use is held to its workspace, shell commands included. A host that
     * holds only its file tools there must still answer `not-confined`. Absent on older hosts.
     */
    workspaceWrites?: 'confined' | 'not-confined'
    /**
     * The host ends the reply in progress at the cost limit, so a cost limit caps spend outright.
     * False while enforcement is `between-replies`. Absent on older hosts.
     */
    hardCostCap?: boolean
    /** Why the agent can't be isolated or held to reading, or what about it isn't proven yet. */
    reason: string | null
  }>
}
