// The handoff a harness switch leaves on a chat's record: cleared once a send delivers it, put back
// when the agent refuses that send.

import type { AgentSessionPendingHandoff } from '../../shared/agent-session-segment'
import type { AgentSessionStoreState } from './agent-session-store-state'

export function clearAgentSessionPendingHandoff(
  draft: AgentSessionStoreState,
  sessionId: string,
  switchItemId: string
): void {
  const record = draft.records.get(sessionId)
  if (record?.pendingHandoff?.switchItemId !== switchItemId) {
    return
  }
  const { pendingHandoff: _sent, ...rest } = record
  draft.records.set(sessionId, { ...rest, updatedAt: Date.now() })
}

/** Nothing when the chat has since switched agents or owes another. */
export function restoreAgentSessionPendingHandoff(
  draft: AgentSessionStoreState,
  sessionId: string,
  liveSegmentId: string | undefined,
  handoff: AgentSessionPendingHandoff
): void {
  const record = draft.records.get(sessionId)
  if (record && !record.pendingHandoff && record.liveSegmentId === liveSegmentId) {
    draft.records.set(sessionId, { ...record, pendingHandoff: handoff, updatedAt: Date.now() })
  }
}
