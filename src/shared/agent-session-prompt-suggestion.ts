/** Sent by a client that can put a provider suggestion into its empty draft. */
export const AGENT_SESSION_PROMPT_SUGGESTION_CLIENT_CAPABILITY =
  'agent-session.prompt-suggestion.v1'

export type AgentSessionPromptSuggestion = {
  /** The just-completed root turn's journal item id, never a child or submission id. */
  turnItemId: string
  text: string
}
