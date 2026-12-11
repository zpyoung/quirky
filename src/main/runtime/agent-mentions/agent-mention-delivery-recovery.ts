import { randomUUID } from 'node:crypto'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '../../../shared/agent-session-journal-types'
import {
  outgoingMentionItemIdentity,
  type AgentJournalMentionItem,
  type AgentMentionItemDelivery,
  type AgentMentionStructuredDelivery
} from '../../../shared/agent-session-mention-item'
import type { AgentSessionJournal } from '../../native-chat/agent-session-journal/journal-store'
import { readJournalSessionEpoch } from '../../native-chat/agent-session-journal/journal-row-table'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from '../../native-chat/agent-session-wire/structured-agent-session-provider-child'
import { resolveLineageRunningSession } from '../orchestration/structured-session-lineage'
import {
  AgentMentionDeliveryWatches,
  type AgentMentionDeliveryReference
} from './agent-mention-delivery-watch'

export const terminalMentionDeliveryOwner = randomUUID()
const watchesByHost = new WeakMap<StructuredAgentSessionHost, AgentMentionDeliveryWatches>()

function watchesFor(host: StructuredAgentSessionHost): AgentMentionDeliveryWatches {
  let watches = watchesByHost.get(host)
  if (!watches) {
    watches = new AgentMentionDeliveryWatches()
    watchesByHost.set(host, watches)
  }
  return watches
}

function logFailure(host: StructuredAgentSessionHost, error: unknown): void {
  host.deps.logger.warn('Could not observe ping delivery', { scope: 'agent-mention', error })
}

function reviseDelivery(
  host: StructuredAgentSessionHost,
  senderId: string,
  journal: AgentSessionJournal,
  pingId: string,
  delivery: AgentMentionItemDelivery,
  matches: (body: AgentJournalMentionItem) => boolean
) {
  const identity = outgoingMentionItemIdentity(pingId)
  const key = agentJournalItemKey(identity)
  return journal.appendResolvedItem(
    () => {
      const body = journal.itemBody(key)
      if (
        host.deps.store.readOnly ||
        body?.kind !== 'mention' ||
        body.direction !== 'outgoing' ||
        body.pingId !== pingId ||
        body.delivery === delivery ||
        (body.delivery !== 'queued' &&
          body.delivery !== 'pending' &&
          body.delivery !== 'unknown') ||
        !matches(body)
      ) {
        return null
      }
      return { identity, body: { ...body, delivery } }
    },
    {
      fence: structuredAgentSessionConversationFence(host.deps.store, senderId),
      turnScope: journal.item(key)?.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE
    }
  )
}

export function observeStructuredMentionDelivery(
  host: StructuredAgentSessionHost,
  senderId: string,
  pingId: string,
  reference: AgentMentionStructuredDelivery,
  target?: AgentSessionJournal
): void {
  if (target && target.epoch !== reference.targetEpoch) {
    return
  }
  const watches = watchesFor(host)
  const { sessionId, kind, id, senderEpoch, targetEpoch } = reference
  const { store, journalDatabase } = host.deps
  let previous = Promise.resolve()
  watches.watch(host.queued.observeDelivery, sessionId, reference, undefined, (delivery) => {
    previous = previous
      .then(async () => {
        if (
          watchesByHost.get(host) !== watches ||
          !store.getRecord(senderId) ||
          readJournalSessionEpoch(journalDatabase.db, senderId) !== senderEpoch
        ) {
          return
        }
        const journal = await host.conversationJournal(senderId)
        await reviseDelivery(host, senderId, journal, pingId, delivery, (body) => {
          const bound = body.structuredDelivery
          return (
            watchesByHost.get(host) === watches &&
            bound?.sessionId === sessionId &&
            bound.kind === kind &&
            bound.id === id &&
            bound.targetEpoch === targetEpoch &&
            bound.senderEpoch === senderEpoch &&
            journal.epoch === senderEpoch &&
            readJournalSessionEpoch(journalDatabase.db, senderId) === senderEpoch &&
            readJournalSessionEpoch(journalDatabase.db, sessionId) === targetEpoch &&
            body.peer.sessionId !== null &&
            body.peer.terminalHandle === null &&
            resolveLineageRunningSession(store, body.peer.sessionId).lineage.includes(sessionId)
          )
        })
      })
      .catch((error: unknown) => logFailure(host, error))
  })
  if (target) {
    watches.refresh(sessionId, target)
  }
}

export function installAgentMentionDeliveryRecovery(host: StructuredAgentSessionHost): () => void {
  const watches = watchesFor(host)
  const stop = host.queued.observeOpen((sessionId, journal) => {
    const { store } = host.deps
    if (store.readOnly) {
      return
    }
    const recover = (
      body: AgentJournalMessageItem,
      kind: AgentMentionDeliveryReference['kind'],
      id: string
    ) => {
      const ping = body.from?.orchestration
      const senders = body.from?.senders
      const root = senders?.length === 1 ? senders[0]?.party.quirkySessionId : null
      if (ping?.message !== 'ping' || !root || !ping.senderSessionId || !ping.senderEpoch) {
        return
      }
      const sender = resolveLineageRunningSession(store, root)
      if (sender.kind !== 'here' || !sender.lineage.includes(ping.senderSessionId)) {
        return
      }
      observeStructuredMentionDelivery(host, ping.senderSessionId, ping.pingId, {
        sessionId,
        targetEpoch: journal.epoch,
        senderEpoch: ping.senderEpoch,
        kind,
        id
      })
    }
    for (const card of journal.queuedMessages.list()) {
      recover(card.body, 'card', card.messageId)
    }
    journal.visitItems((itemId, _sequence, body) => {
      if (
        body.kind === 'message' &&
        body.role === 'user' &&
        body.from?.orchestration?.message === 'ping'
      ) {
        const identity = parseAgentJournalItemKey(itemId)
        if (identity?.provider === 'quirky' && 'clientMessageId' in identity) {
          const submission = journal.submission(identity.clientMessageId)
          if (submission && !submission.queuedMessageId) {
            recover(body, 'submission', identity.clientMessageId)
          }
        }
      } else if (
        body.kind === 'mention' &&
        body.direction === 'outgoing' &&
        body.delivery === 'pending' &&
        body.peer.terminalHandle &&
        body.terminalDeliveryOwner !== terminalMentionDeliveryOwner
      ) {
        // A crash could have landed an unrecorded terminal write; there is no durable receipt.
        const epoch = journal.epoch
        void reviseDelivery(
          host,
          sessionId,
          journal,
          body.pingId,
          'unknown',
          (current) =>
            watchesByHost.get(host) === watches &&
            journal.epoch === epoch &&
            current.delivery === 'pending' &&
            current.peer.terminalHandle === body.peer.terminalHandle &&
            current.terminalDeliveryOwner === body.terminalDeliveryOwner
        ).catch((error: unknown) => logFailure(host, error))
      }
    })
    watches.refresh(sessionId, journal)
  })
  return () => {
    stop()
    watches.clear()
    watchesByHost.delete(host)
  }
}
