// How consults ride the lead chat's own lifecycle: a rewind cancels them and retires the peers it
// cut, a fork carries the cards as history with no peers, a closed peer tab keeps its session, and
// peer sessions stay out of every surface that would give them a tab.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import type { AgentSessionStatusEvent } from '../../../shared/agent-session-wire'
import { openPointIdentity } from '../../../shared/consult/consult-journal-items'
import { isLivePeer, type AgentSessionPeerOf } from '../../../shared/consult/consult-peer-record'
import type { JournalReplacementItem } from '../agent-session-journal/journal-epoch-replacement'
import type { StructuredAgentSessionStatusSubscriber } from '../agent-session-wire/structured-agent-session-status-feed-deps'
import type { HostConsultService } from './consult-service'

type PeerRecordLookup = (sessionId: string) => { peerOf?: AgentSessionPeerOf } | null

/** A peer session, live or retired: it never gets a tab, a sidebar row or a restore of its own. */
export function isPeerRecord(record: { peerOf?: AgentSessionPeerOf } | null | undefined): boolean {
  return record?.peerOf !== undefined
}

export function withoutPeerSessions<T extends { sessionId: string }>(
  entries: readonly T[],
  getRecord: PeerRecordLookup
): T[] {
  return entries.filter((entry) => !isPeerRecord(getRecord(entry.sessionId)))
}

/** The status feed as session lists read it: peer sessions dropped from snapshots and updates. */
export function withoutPeerStatus(
  subscriber: StructuredAgentSessionStatusSubscriber,
  getRecord: PeerRecordLookup
): StructuredAgentSessionStatusSubscriber {
  const isPeer = (sessionId: string): boolean => isPeerRecord(getRecord(sessionId))
  return {
    id: subscriber.id,
    emit: (event: AgentSessionStatusEvent) => {
      switch (event.type) {
        case 'snapshot':
          subscriber.emit({
            ...event,
            sessions: event.sessions.filter((session) => !isPeer(session.sessionId)),
            ...(event.namingActiveSessionIds
              ? { namingActiveSessionIds: event.namingActiveSessionIds.filter((id) => !isPeer(id)) }
              : {})
          })
          return
        case 'status':
          if (!isPeer(event.session.sessionId)) {
            subscriber.emit(event)
          }
          return
        case 'end':
          subscriber.emit(event)
      }
    }
  }
}

/** Closing a live peer's tab only hides it: its session, and any turn it runs, carries on. */
export function tabCloseKeepsSession(
  record: { peerOf?: AgentSessionPeerOf } | null | undefined
): boolean {
  return isLivePeer(record?.peerOf)
}

/**
 * The lead's peer cards, debate rounds and Open markers up to `fromItemId`, for a fork that copies
 * the provider conversation natively and so replays no journal. Each takes an identity scoped to
 * the fork, so nothing in the source chat ever revises it; an Open marker's id moves with it, so
 * the fork resolves its own copy.
 */
export function forkedConsultItems(
  items: readonly AgentJournalRenderItem[],
  fromItemId: string | undefined,
  forkSessionId: string
): JournalReplacementItem[] {
  const from = fromItemId ? items.findIndex((item) => item.itemId === fromItemId) : -1
  const kept = from === -1 ? items : items.slice(0, from + 1)
  return kept.flatMap((item): JournalReplacementItem[] => {
    const { body } = item
    const base = {
      observedAt: item.observedAt,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE,
      ownerFence: 0
    }
    switch (body.kind) {
      case 'peer-card':
      case 'debate-round':
        return [
          {
            ...base,
            identity: {
              provider: 'quirky',
              clientMessageId: `fork:${forkSessionId}:${item.itemId}`
            },
            body
          }
        ]
      case 'open-point': {
        const openPointId = `${body.openPointId}:fork:${forkSessionId}`
        return [
          { ...base, identity: openPointIdentity(openPointId), body: { ...body, openPointId } }
        ]
      }
      default:
        return []
    }
  })
}

/** What the chat host calls around a lead's rewind and close. */
export type ConsultSessionLifecycle = {
  /** Cancels the lead's consults and debate, waiting for them to settle, and notes which peers
   *  spoke after `cutItemId`; `afterRewind` retires those once the rewind succeeded. */
  beforeRewind: (
    leadSessionId: string,
    cutItemId: string
  ) => Promise<{ afterRewind: () => Promise<void> }>
  /** The lead's chat was closed by its owner. */
  leadClosed: (leadSessionId: string) => Promise<void>
}

/** Runs a lead's rewind between the consult hooks: cancelled first, cut peers retired after. */
export async function rewindWithConsults<R extends { ok: boolean }>(
  lifecycle: ConsultSessionLifecycle | null,
  params: { envelope: { sessionId: string }; itemId: string },
  rewind: () => Promise<R>
): Promise<R> {
  const consults = await lifecycle?.beforeRewind(params.envelope.sessionId, params.itemId)
  const result = await rewind()
  if (result.ok) {
    await consults?.afterRewind()
  }
  return result
}

export function createConsultSessionLifecycle(
  service: Pick<HostConsultService, 'engine' | 'cancelInFlight' | 'closeLead'>
): ConsultSessionLifecycle {
  const { engine } = service
  return {
    beforeRewind: async (leadSessionId, cutItemId) => {
      if (isPeerRecord(engine.ports.store.getRecord(leadSessionId))) {
        return { afterRewind: async () => undefined }
      }
      // read before the rewind: afterwards the cut cards are gone
      const items = (await engine.writer.journal(leadSessionId)).snapshot().items
      const cut = items.find((item) => item.itemId === cutItemId)
      const cutPeers = new Set(
        cut
          ? items.flatMap(({ sequence, body }) =>
              body.kind === 'peer-card' && sequence > cut.sequence ? [body.peerSessionId] : []
            )
          : []
      )
      await service.cancelInFlight(leadSessionId)
      return {
        afterRewind: async () => {
          for (const sessionId of cutPeers) {
            const peerOf = engine.ports.store.getRecord(sessionId)?.peerOf
            if (isLivePeer(peerOf) && peerOf.leadSessionId === leadSessionId) {
              await engine.registry.retire(sessionId)
            }
          }
        }
      }
    },
    leadClosed: async (leadSessionId) => {
      if (!isPeerRecord(engine.ports.store.getRecord(leadSessionId))) {
        await service.closeLead(leadSessionId)
      }
    }
  }
}
