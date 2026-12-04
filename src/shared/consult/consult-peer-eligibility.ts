import type { StructuredAgentId } from '../agent-session-provider-handle'

/** Harnesses whose read-only enforcement is verified, so a session of theirs may serve as a peer.
 *  An ACP harness joins only once its permission traffic is proven to cover every write and
 *  command; antigravity and pi never do. */
export const PEER_ELIGIBLE_AGENTS: ReadonlySet<StructuredAgentId> = new Set([
  'claude',
  'codex',
  'omp'
])

export function isPeerEligibleAgent(agent: string): boolean {
  return PEER_ELIGIBLE_AGENTS.has(agent)
}
