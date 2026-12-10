import type { AgentSessionStoreTransactions } from './agent-session-store-transactions'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import type {
  AgentSessionSegmentSwitchPlan,
  switchAgentSessionLiveSegment
} from './agent-session-record-store'
import {
  commitConversationClearRecord,
  type AgentSessionConversationClear
} from './agent-session-conversation-command-record'
import { settleAgentSessionOperationInto } from './agent-session-operation-admission'
import { commitAgentSessionRewindCompletion } from './agent-session-rewind-completion'

export function createAgentSessionConversationReceipts(
  transactions: Pick<AgentSessionStoreTransactions, 'receipt'>,
  switchLiveSegment: typeof switchAgentSessionLiveSegment
) {
  return {
    clear: (
      clear: () => AgentSessionConversationClear,
      operation: { callerKey: string; operationId: string }
    ) =>
      transactions.receipt((draft) => {
        const completed = clear()
        commitConversationClearRecord(draft, completed)
        settleAgentSessionOperationInto(draft, {
          ...operation,
          outcome: {
            status: 'succeeded',
            sessionId: completed.sessionId,
            conversationCommand: completed.command
          }
        })
      }),
    rewind: (
      ...args: Parameters<typeof commitAgentSessionRewindCompletion> extends [unknown, ...infer A]
        ? A
        : never
    ) => transactions.receipt((draft) => commitAgentSessionRewindCompletion(draft, ...args)),
    /** Publish a fresh same-harness segment only if the retained transcript commits with it. */
    portableRewind: (
      sessionId: string,
      plan: AgentSessionSegmentSwitchPlan,
      operation: Parameters<typeof settleAgentSessionOperationInto>[1]
    ) =>
      transactions.receipt((draft) => {
        const record = draft.records.get(sessionId)!
        const next = switchLiveSegment(record, plan)
        draft.records.set(sessionId, {
          ...next,
          ...(record.launchArgs ? { launchArgs: record.launchArgs } : {})
        })
        settleAgentSessionOperationInto(draft, operation)
      }),
    /** The archived provider past cannot safely be resumed, but its segment ownership is restored. */
    undoRewind: (
      sessionId: string,
      original: AgentSessionRecord,
      plan: AgentSessionSegmentSwitchPlan
    ) =>
      transactions.receipt((draft) => {
        const { rewind: _rewind, ...current } = draft.records.get(sessionId)!
        const next = switchLiveSegment(current, plan)
        draft.records.set(sessionId, {
          ...next,
          dormantSegments: original.dormantSegments ?? [],
          ...(original.launchArgs ? { launchArgs: original.launchArgs } : {})
        })
      })
  }
}
