import { mayBeReadOnlyChat } from '../../../shared/agent-session-launch-bounds'
import type { AgentSessionLease, AgentSessionRecord } from '../../../shared/agent-session-record'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { structuredAgentSessionHistory } from '../../runtime/structured-agent-roster'

export type StructuredProviderSessionOwnership = {
  sessionId: string
  workspaceId: string
  provider: StructuredAgentId
  providerSessionId: string
  conversationName?: string
  isReadOnly?: true
  lease: AgentSessionLease
}

/** Which chat owns each conversation, under the Session History row id its agent's registration
 *  names: the one index both the duplicate-adoption check and Session History ownership read. */
export function listStructuredProviderSessionOwnership(
  records: readonly AgentSessionRecord[]
): StructuredProviderSessionOwnership[] {
  return records.flatMap((record) => {
    const history = structuredAgentSessionHistory(record.provider)
    return history
      ? record.providerHandleChain.map((link) => ({
          sessionId: record.sessionId,
          workspaceId: record.location.workspaceId,
          provider: record.provider,
          providerSessionId: history.rowSessionId(link),
          conversationName: record.conversationName,
          ...(mayBeReadOnlyChat(record) ? { isReadOnly: true as const } : {}),
          lease: record.lease
        }))
      : []
  })
}
