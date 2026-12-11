import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import { chatReviewNoticeBody } from '../../../shared/native-chat-review'
import { resolveAgentSessionLaunchDirectory } from '../../runtime/agent-session-launch-directory'
import { ChatReviewWatchStore } from '../agent-session-journal/chat-review-watch-store'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { ChatReviewCards, chatReviewCheckKey } from '../agent-session-timeline/chat-review-cards'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'
import { structuredAgentSessionConversationFence } from './structured-agent-session-provider-child'
import { StructuredAgentSessionTurnObserver } from './structured-agent-session-turn-observer'
import { getHostTurnObserverListener } from './turn-observer-listener'

export function createHostTurnObserver(
  deps: Pick<
    StructuredAgentSessionHostDeps,
    'store' | 'resolveWorkspacePath' | 'logger' | 'journalDatabase'
  >,
  openJournal: (sessionId: string) => Promise<AgentSessionJournal>
): StructuredAgentSessionTurnObserver {
  const { store, journalDatabase, resolveWorkspacePath } = deps
  const workspace = async (sessionId: string) => {
    const record = store.getRecord(sessionId)
    if (!record || !resolveWorkspacePath) {
      return null
    }
    return {
      directory: await resolveAgentSessionLaunchDirectory({ store, resolveWorkspacePath }, record),
      kind: record.location.workspaceKind
    }
  }
  const reviewCards = journalDatabase.readOnly
    ? undefined
    : new ChatReviewCards({
        store: new ChatReviewWatchStore(journalDatabase),
        resolve: async (pending) => {
          const { sessionId, epoch, toolItemId, turnScope } = pending
          const target = await workspace(sessionId)
          if (!target) {
            return null
          }
          const journal = await openJournal(sessionId)
          const identity = {
            provider: 'quirky',
            clientMessageId: `chat-review:${chatReviewCheckKey(pending)}`
          } as const
          const resultId = agentJournalItemKey(identity)
          const current = () =>
            !journalDatabase.isClosed &&
            journal.cursor().epoch === epoch &&
            journal.itemBody(toolItemId)?.kind === 'tool-call' &&
            !journal.itemBody(resultId)
          if (!current()) {
            return null
          }
          return {
            directory: target.directory,
            current,
            publish: async (_key, notice) => {
              await journal.appendResolvedItem(
                () => (current() ? { identity, body: chatReviewNoticeBody(notice) } : null),
                { fence: structuredAgentSessionConversationFence(store, sessionId), turnScope }
              )
            }
          }
        }
      })
  try {
    reviewCards?.restore()
  } catch (error) {
    deps.logger.warn('restoring chat CI watches failed', { scope: 'chat-review', error })
  }
  return new StructuredAgentSessionTurnObserver({
    workspace,
    fence: (sessionId) => structuredAgentSessionConversationFence(store, sessionId),
    canWrite: () => !store.readOnly,
    ...(reviewCards ? { reviewCards } : {}),
    logger: deps.logger,
    get turnListener() {
      return getHostTurnObserverListener()
    }
  })
}
