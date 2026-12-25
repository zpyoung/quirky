// Going on with work an agent saved, with nobody there to send a message.
//
// A provider that keeps its own durable work says when a chat needs a process again. The start is
// the one a message makes, so the same lease, recovery and reconciliation come first; only what
// asked for it differs, and there is no message to carry the reason when it fails.

import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session-journal-types'
import { structuredAgentSessionStartFailureRowIdentity } from '../../../shared/structured-agent-session-start-failure-row-key'
import type { JournalLifecycleMutationInput } from '../agent-session-journal/journal-row-builders'
import { startStructuredAgentSessionAgent } from './structured-agent-session-agent-start'
import type { StructuredAgentSessionAttachContext } from './structured-agent-session-attach-context'
import { structuredAgentSessionStartFailure } from './structured-agent-session-failure-text'
import { structuredAgentSessionConversationFence } from './structured-agent-session-provider-child'
import { structuredAgentSessionFailureWordsContext } from './structured-agent-session-send-preparation'
import {
  refusedStructuredAgentSessionStart,
  structuredAgentSessionStartFailureRow
} from './structured-agent-session-start-failure-row'

/** `aborted`: a close, a Stop or quit ended the start, so it says nothing about the work. */
export type StructuredAgentSessionSavedWorkStart = 'started' | 'failed' | 'aborted'

export type StructuredAgentSessionSavedWork = {
  /** `key` names the wake, so a start that fails for it twice says so once, and not at all when
   *  `isExplained`: the provider then said why itself. */
  start(
    sessionId: string,
    key: string,
    isExplained: () => boolean
  ): Promise<StructuredAgentSessionSavedWorkStart>
  /** Says in the chat, in the provider's own words, why its saved work is not going on. */
  say(sessionId: string, key: string, text: string): Promise<void>
}

export function createStructuredAgentSessionSavedWork(
  context: () => StructuredAgentSessionAttachContext
): StructuredAgentSessionSavedWork {
  const writeRow = (sessionId: string, key: string, row: JournalLifecycleMutationInput) => {
    const { serialize, openConversation, deps } = context()
    return serialize(sessionId, async () => {
      const conversation = await openConversation(sessionId)
      await conversation?.journal.appendLifecycleBatch({
        settlementId: `saved-work:${key}`,
        fence: structuredAgentSessionConversationFence(deps.store, sessionId),
        recovered: true,
        mutations: [row]
      })
    })
  }
  return {
    async start(sessionId, key, isExplained) {
      const outcome = await startStructuredAgentSessionAgent(context(), sessionId)
      if (outcome.ok) {
        return 'started'
      }
      if (outcome.aborted) {
        return 'aborted'
      }
      if (isExplained()) {
        return 'failed'
      }
      const record = context().deps.store.getRecord(sessionId)
      const words = structuredAgentSessionStartFailure(
        refusedStructuredAgentSessionStart(record, outcome).cause,
        structuredAgentSessionFailureWordsContext(record)
      )
      await writeRow(sessionId, key, structuredAgentSessionStartFailureRow(key, words))
      return 'failed'
    },
    say: (sessionId, key, text) =>
      writeRow(sessionId, key, {
        kind: 'item',
        identity: structuredAgentSessionStartFailureRowIdentity(key),
        body: { kind: 'status', text, tone: 'error' },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      })
  }
}
