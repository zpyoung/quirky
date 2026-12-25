import { isLimitedAgentSession } from '../../shared/agent-session-launch-bounds'
import { getStructuredAgentSessionHost } from './agent-session-wire/structured-agent-session-registry'

/** Whether the chat was started with a time or cost limit, read from the store now. */
export function isLimitedChatSession(sessionId: string): boolean {
  const record = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)
  return record ? isLimitedAgentSession(record) : false
}
