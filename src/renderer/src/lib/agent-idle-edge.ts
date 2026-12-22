import { isClaudeAgent } from '../../../shared/agent-detection'
import type { AgentStatusEntry } from '../../../shared/agent-status-types'

/** Claude owns the edge: its title says so, or its status row does once the title drops its glyph. */
export function isClaudeIdleEdge(title: string, entry: AgentStatusEntry | undefined): boolean {
  return isClaudeAgent(title) || entry?.agentType === 'claude'
}
