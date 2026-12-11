import { randomUUID } from 'node:crypto'
import type { AgentJournalMessageItem } from '../../../shared/agent-session-journal-types'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session-journal-item-key'
import {
  outgoingMentionItemIdentity,
  type AgentJournalMentionItem,
  type AgentMentionItemDelivery
} from '../../../shared/agent-session-mention-item'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/structured-agent-session-host'
import { writeStructuredAgentSessionMention } from '../../native-chat/agent-session-wire/structured-agent-session-mentions'
import { resolveLineageRunningSession } from '../orchestration/structured-session-lineage'
import {
  AgentMentionDeliveryWatches,
  type AgentMentionDeliveryReference
} from './agent-mention-delivery-watch'

export const terminalMentionDeliveryOwner = randomUUID()
const watchesByHost = new WeakMap<StructuredAgentSessionHost, AgentMentionDeliveryWatches>()

export function agentMentionDeliveryWatches(
  host: StructuredAgentSessionHost
): AgentMentionDeliveryWatches {
  let watches = watchesByHost.get(host)
  if (!watches) {
    watches = new AgentMentionDeliveryWatches()
    watchesByHost.set(host, watches)
  }
  return watches
}

function writeDelivery(
  host: StructuredAgentSessionHost,
  sessionId: string,
  body: AgentJournalMentionItem,
  delivery: AgentMentionItemDelivery
): Promise<void> {
  return host.conversationJournal(sessionId).then((journal) =>
    writeStructuredAgentSessionMention({
      store: host.deps.store,
      sessionId,
      journal,
      identity: outgoingMentionItemIdentity(body.pingId),
      body: { ...body, delivery }
    })
  )
}

async function updateSender(
  host: StructuredAgentSessionHost,
  originSessionId: string,
  targetSessionId: string,
  pingId: string,
  delivery: AgentMentionItemDelivery
): Promise<void> {
  const { store } = host.deps
  const key = agentJournalItemKey(outgoingMentionItemIdentity(pingId))
  for (const sessionId of resolveLineageRunningSession(store, originSessionId).lineage) {
    const body = await host.readItemBody(sessionId, key)
    if (body?.kind !== 'mention' || body.direction !== 'outgoing') {
      continue
    }
    if (
      body.delivery !== delivery &&
      body.peer.sessionId &&
      resolveLineageRunningSession(store, body.peer.sessionId).lineage.includes(targetSessionId)
    ) {
      await writeDelivery(host, sessionId, body, delivery)
    }
    return
  }
}

export function installAgentMentionDeliveryRecovery(host: StructuredAgentSessionHost): () => void {
  const watches = agentMentionDeliveryWatches(host)
  const logFailure = (error: unknown) =>
    host.deps.logger.warn('Could not restore ping delivery status', {
      scope: 'agent-mention',
      error
    })
  return host.queued.observeOpen((sessionId, journal) => {
    if (host.deps.store.readOnly) {
      return
    }
    const recover = (body: AgentJournalMessageItem, reference: AgentMentionDeliveryReference) => {
      const ping = body.from?.orchestration
      const sender = body.from?.senders[0]?.party.quirkySessionId
      if (ping?.message !== 'ping' || !sender) {
        return
      }
      let previous = Promise.resolve()
      watches.watch(host.queued.observeDelivery, sessionId, reference, undefined, (delivery) => {
        previous = previous
          .then(() => updateSender(host, sender, sessionId, ping.pingId, delivery))
          .catch(logFailure)
      })
    }
    for (const card of journal.queuedMessages.list()) {
      recover(card.body, { kind: 'card', id: card.messageId })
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
            recover(body, { kind: 'submission', id: identity.clientMessageId })
          }
        }
      } else if (
        body.kind === 'mention' &&
        body.direction === 'outgoing' &&
        body.delivery === 'pending' &&
        body.peer.terminalHandle &&
        body.terminalDeliveryOwner !== terminalMentionDeliveryOwner
      ) {
        // The old process's held queue is gone. A crash could have landed an unrecorded write.
        void writeDelivery(host, sessionId, body, 'unknown').catch(logFailure)
      }
    })
    watches.refresh(sessionId, journal)
  })
}
