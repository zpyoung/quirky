import type { StructuredAgentId } from '../agent-session-provider-handle'

/** Harnesses whose model tool calls are verified read-only, so a session of theirs may serve as a
 *  peer. Antigravity still runs a workspace's own hooks and MCP servers without asking; pi's
 *  enforcement is unverified. */
export const PEER_ELIGIBLE_AGENTS: ReadonlySet<StructuredAgentId> = new Set([
  'claude',
  'codex',
  'omp',
  'antigravity'
])

export function isPeerEligibleAgent(agent: string): boolean {
  return PEER_ELIGIBLE_AGENTS.has(agent)
}
