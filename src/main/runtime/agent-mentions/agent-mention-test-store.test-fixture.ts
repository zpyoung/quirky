import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session-record.test-fixture'
import { applyAgentMentionHandleChoice } from '../agent-session-record-mention-handle'
import { structuredSessionMailReach } from '../orchestration/structured-session-mail-address'
import { AgentMentionDirectory, type AgentMentionRecordStore } from './agent-mention-directory'
import type { AgentMentionTerminalSource } from './agent-mention-terminal-source'
import type { TerminalMentionHandleStore } from './terminal-mention-handle-store'

export function chatRecord(
  sessionId: string,
  overrides: Partial<AgentSessionRecord> = {}
): AgentSessionRecord {
  return {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId })),
    ...overrides
  }
}

/** `from` continued in `into` by a committed `/clear`, as the host records it. */
export function clearedRecord(from: AgentSessionRecord, into: string): AgentSessionRecord {
  return {
    ...from,
    conversationCommand: {
      command: 'clear',
      state: 'completed',
      replacementSessionId: into,
      operationId: 'op-clear',
      callerKey: 'caller',
      phase: 'committed'
    }
  }
}

/** Assignment runs the store's own transaction body over an in-memory record map. */
export function mentionTestStore(
  records: AgentSessionRecord[],
  visible?: () => string[]
): AgentMentionRecordStore & { records: Map<string, AgentSessionRecord> } {
  const map = new Map(records.map((record) => [record.sessionId, record]))
  return {
    records: map,
    getRecord: (id) => map.get(id) ?? null,
    listRecords: () => [...map.values()],
    ...(visible
      ? { getVisibleSessionTabIndex: () => ({ present: true, sessionIds: visible() }) }
      : {}),
    assignMentionHandle: async (sessionId, choose) =>
      applyAgentMentionHandleChoice(map, sessionId, choose, 5_000)
  }
}

export function mentionTestDirectory(
  store: AgentMentionRecordStore,
  terminals: AgentMentionTerminalSource | null = null,
  savedPeerNames: () => ReadonlySet<string> = () => new Set(),
  terminalHandleStore?: () => TerminalMentionHandleStore | null
): AgentMentionDirectory {
  return new AgentMentionDirectory({
    store: () => store,
    reach: (reader, record) => structuredSessionMailReach(reader, record, null),
    terminals: () => terminals,
    savedPeerNames,
    terminalHandleStore,
    // always the first free name, so a collision would surface
    random: () => 0
  })
}
