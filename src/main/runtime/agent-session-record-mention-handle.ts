import { readAgentMentionHandle } from '../../shared/agent-mention-handle'
import type { AgentSessionRecord } from '../../shared/agent-session-record'

/** Every handle a record holds, except `sessionId`'s own. */
export function takenAgentMentionHandles(
  records: Iterable<AgentSessionRecord>,
  exceptSessionId?: string
): Set<string> {
  const taken = new Set<string>()
  for (const record of records) {
    const handle = readAgentMentionHandle(record.mentionHandle)
    if (handle && record.sessionId !== exceptSessionId) {
      taken.add(handle)
    }
  }
  return taken
}

/**
 * What a handle assignment decides, given every handle other records hold and the record's own:
 * the handle to store, or null to leave the record as it is.
 */
export type AgentMentionHandleChoice = (
  taken: ReadonlySet<string>,
  current: string | null
) => string | null

export function applyAgentMentionHandleChoice(
  records: Map<string, AgentSessionRecord>,
  sessionId: string,
  choose: AgentMentionHandleChoice,
  now: number
): AgentSessionRecord | null {
  const record = records.get(sessionId)
  if (!record) {
    return null
  }
  const current = readAgentMentionHandle(record.mentionHandle)
  const chosen = choose(takenAgentMentionHandles(records.values(), sessionId), current)
  if (chosen === null || chosen === record.mentionHandle) {
    return record
  }
  const next = { ...record, mentionHandle: chosen, updatedAt: now }
  records.set(sessionId, next)
  return next
}
