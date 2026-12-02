import {
  resolveRowAgentIdentity,
  type RowAgentIdentity
} from '@/components/sidebar/worktree-agent-row-type'
import type { AgentPaneThread } from './activity-thread-types'

/** A thread reads as Chat when the status row behind it belongs to a structured chat. */
export function activityThreadAgentIdentity(thread: AgentPaneThread): RowAgentIdentity {
  const entry = thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry
  return entry ? resolveRowAgentIdentity(entry, thread.tab, thread.agentType) : thread.agentType
}
