import type {
  ChatContextChange,
  ChatContextChangeResult,
  ChatContextInspection
} from '../../../shared/chat-context/chat-context'
import { PINNED_CONTEXT_CONTRACT } from '../../../shared/harness-bridge/harness-module-contracts'
import type { HarnessBridgeRecords } from '../../pi/harness-bridge/harness-bridge-records'
import type { StructuredAgentSessionHostDeps } from '../agent-session-wire/structured-agent-session-host-types'
import { ChatContext, lastReport, roomOf } from './chat-context'
import type { KnowledgeCandidate } from './effective-context'
import type { ChatContextScopeKeys } from './chat-context-records'

/** `person` is false for a call an agent or a script made: it never hears of what only people may
 *  see, and what it pins waits for a person. */
type ChatContextReader = { person: boolean }

type HostChatContext = {
  read(sessionId: string, reader: ChatContextReader): Promise<ChatContextInspection>
  change(
    sessionId: string,
    change: ChatContextChange,
    reader: ChatContextReader
  ): Promise<ChatContextChangeResult>
  /** What the person pinned or set as the goal, in their words. */
  instructions(sessionId: string): string[]
  /** The candidates the next request has room for, beside everything that is pinned. */
  knowledgeSent(
    sessionId: string,
    candidates: readonly KnowledgeCandidate[]
  ): readonly KnowledgeCandidate[]
  /** Gives a fork what its chat holds; call it before the fork can run. */
  carry(from: string, to: string): void
  forget(sessionId: string): void
  forgetWorkspace(workspaceId: string): void
}

/** What `agentSession.context` and `agentSession.contextChange` call. */
export function createHostChatContext(
  deps: () => StructuredAgentSessionHostDeps,
  records: HarnessBridgeRecords,
  knowledge: (sessionId: string) => Promise<KnowledgeCandidate[]> = async () => []
): HostChatContext {
  let context: ChatContext | undefined
  const chatContext = () =>
    (context ??= new ChatContext(() => deps().journalDatabase, deps().contextResources))
  const keysOf = (session: string): ChatContextScopeKeys => {
    const record = deps().store.getRecord(session)
    if (!record) {
      throw new Error('the chat is gone')
    }
    return { session, workspace: record.location.workspaceId }
  }
  const reportsOf = (session: string): unknown[] =>
    records.eventPayloads(session, PINNED_CONTEXT_CONTRACT.id, 'request-sent')
  const read: HostChatContext['read'] = async (session, { person }) => {
    const { store, adapter } = deps()
    const inspection = chatContext().inspect(keysOf(session), {
      standing: adapter.contextStanding?.(session, store.getRecord(session)?.provider) ?? {
        state: 'unsupported'
      },
      reports: reportsOf(session),
      knowledge: await knowledge(session)
    })
    return person
      ? inspection
      : {
          ...inspection,
          entries: inspection.entries.filter(({ reason }) => reason !== 'human-only')
        }
  }
  return {
    read,
    async change(session, change, reader) {
      const reason = chatContext().change(keysOf(session), change, { suggest: !reader.person })
      return reason ? { ok: false, reason } : { ok: true, context: await read(session, reader) }
    },
    instructions: (session) => chatContext().instructions(keysOf(session)),
    knowledgeSent: (session, candidates) =>
      chatContext().effective(keysOf(session), roomOf(lastReport(reportsOf(session))), candidates)
        .knowledge,
    carry: (from, to) => chatContext().carry(from, to),
    forget: (session) => chatContext().forget(session),
    forgetWorkspace: (workspace) => chatContext().forgetWorkspace(workspace)
  }
}
