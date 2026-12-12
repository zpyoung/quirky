export type ClaudePromptCacheDeadlineInput = {
  /** The host's configured cache lifetime; zero or less means the timer is off. */
  ttlMs: number
  now: number
  agentType: string | null | undefined
  state: string
  /** When the settled `done` state began on the host's clock. */
  stateStartedAt: number
  interrupted?: boolean
  /** The agent runs on this host rather than behind an SSH connection. */
  local: boolean
  /** A live PTY or a host-owned structured chat backs the row. */
  ownerLive: boolean
}

/**
 * When the host's own Claude prompt cache runs out for a settled, owned, uninterrupted session, or
 * undefined where no deadline can be vouched for. Every client surface reads this one answer.
 */
export function claudePromptCacheDeadline(
  input: ClaudePromptCacheDeadlineInput
): number | undefined {
  if (
    input.ttlMs <= 0 ||
    !input.local ||
    !input.ownerLive ||
    input.agentType !== 'claude' ||
    input.state !== 'done' ||
    input.interrupted
  ) {
    return undefined
  }
  const expiresAt = input.stateStartedAt + input.ttlMs
  return expiresAt > input.now ? expiresAt : undefined
}
