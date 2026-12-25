import type { SessionChatsContext } from './session-chats.js'

/** Where an agent runs, and what it may do before it asks. */
export type SessionStart = {
  surface: 'chat' | 'terminal'
  /** `own-settings` when the host can't tell which of the others its setup amounts to. */
  permissionMode: 'plan' | 'ask' | 'accept-edits' | 'auto' | 'full-access' | 'own-settings'
}

export type SessionsContext = SessionChatsContext & {
  launch(input: {
    operationId: string
    projectKey: string
    workspaceId: string
    hostId?: string
    agent: string
    model?: string | null
    effort?: string | null
    title?: string
    systemPrompt?: string
    prompt?: string
    continueSessionId?: string | null
    interactive?: boolean
    leaseId?: string
    /** What a person approved. Refused with `agent_unavailable` when it would now start otherwise. */
    reviewed?: SessionStart
  }): Promise<
    | {
        status: 'started'
        sessionId: string
        surface: 'chat' | 'terminal'
        agent: string
        model: string | null
        startedAt: string
        /** Set when the agent runs but never received its prompt. */
        promptDelivered?: false
      }
    | { status: 'refused'; code: string; reason: string }
  >
  stop(input: {
    operationId: string
    projectKey: string
    sessionId: string
  }): Promise<{ status: 'stopped' | 'not_found' }>
  inspect(input: { projectKey: string; sessionId: string }): Promise<{
    found: boolean
    state: 'active' | 'idle' | 'waiting' | 'ended' | 'missing'
    workspaceId: string | null
    hostId: string | null
    waitingReason: string | null
    /** With `ended`: opening its terminal resumes this agent, so a new one would be a second. */
    asleep?: true
  }>
  setTitle(input: { projectKey: string; sessionId: string; title: string }): Promise<{ ok: true }>
  /** Agents this host can start in the project. Requires sessions.directory@1. */
  agents(input: { projectKey: string; workspaceId?: string }): Promise<{
    agents: {
      id: string
      label: string
      isDefault: boolean
      /** The ways it can start now. Requires sessions.reviewedStart@1. */
      starts?: SessionStart[]
    }[]
  }>
  /** Every open agent session in the project, whoever started it. Requires sessions.directory@1. */
  list(input: { projectKey: string }): Promise<{
    sessions: {
      sessionId: string
      workspaceId: string
      workspaceName: string
      agent: string | null
      title: string
      state: 'active' | 'idle' | 'waiting'
      unavailable: string | null
    }[]
  }>
  /** Sends one prompt to an open session. Requires sessions.directory@1. */
  send(input: {
    operationId: string
    projectKey: string
    sessionId: string
    prompt: string
  }): Promise<{ status: 'sent' } | { status: 'refused'; code: string; reason: string }>
  /** What became of a launch. Never starts anything. Requires sessions.reviewedStart@1. */
  receipt(input: { projectKey: string; operationId: string }): Promise<
    | { state: 'missing' | 'pending' | 'unknown' }
    /** The agent started, then the host stopped it because the plugin lost access. */
    | { state: 'stopped' }
    | {
        state: 'started'
        sessionId: string
        surface: 'chat' | 'terminal'
        agent: string | null
        startedAt: string
        prompt: 'sent' | 'missed' | 'unconfirmed'
      }
  >
  /**
   * Fills in New loop for the person to start. Desktop invocations only. Requires
   * sessions.reviewedStart@1, and a `loops.verifyDraft` version 1 provider for `quirky.host`.
   */
  draftLoop(input: {
    operationId: string
    projectKey: string
    workspaceId: string
    name: string
    prompt: string
  }): Promise<{ result: 'opened' | 'unavailable' }>
  /** What became of a draft. `withdraw` ends one that nobody started. Requires sessions.reviewedStart@1. */
  loopStart(input: {
    operationId: string
    projectKey: string
    withdraw?: true
  }): Promise<
    | { state: 'missing' | 'draft' | 'pending' | 'unknown' }
    | { state: 'started'; loopId: string; name: string }
  >
}
