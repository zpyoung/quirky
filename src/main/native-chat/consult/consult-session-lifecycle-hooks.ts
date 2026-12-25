// How consults ride the lead chat's own lifecycle: a rewind cancels them and retires the peers it
// cut, a fork carries the cards as history with no peers, a closed peer tab keeps its session, and
// peer sessions stay out of every surface that would give them a tab.

import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import type { AgentSessionStatusEvent } from '../../../shared/agent-session-wire'
import { openPointIdentity } from '../../../shared/consult/consult-journal-items'
import { isLivePeer, type AgentSessionPeerOf } from '../../../shared/consult/consult-peer-record'
import type { JournalReplacementItem } from '../agent-session-journal/journal-epoch-replacement'
import type { StructuredAgentSessionCloseCause } from '../agent-session-wire/structured-agent-session-host-lifetime'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger'
import type { StructuredAgentSessionStatusSubscriber } from '../agent-session-wire/structured-agent-session-status-feed-deps'
import type { StructuredAgentSessionStatusSink } from '../agent-session-wire/structured-agent-session-status-ownership'
import type { ChatDelegation } from '../delegation/chat-delegation'
import { forgetConsultLeadDelivery } from './consult-lead-delivery'
import type { HostConsultService } from './consult-service'
import { createLeadReplacement, type LeadReplacement } from './lead-replacement'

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
  records: { getRecord: PeerRecordLookup }
): StructuredAgentSessionStatusSubscriber {
  const isPeer = (sessionId: string): boolean => isPeerRecord(records.getRecord(sessionId))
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

/** The agent-status sink sidebar rows come from, publishing no row for a peer session. */
export function withoutPeerRows(
  sink: StructuredAgentSessionStatusSink | undefined,
  getRecord: PeerRecordLookup
): StructuredAgentSessionStatusSink | undefined {
  if (!sink) {
    return undefined
  }
  // bound, not spread: a sink may keep its methods on a prototype
  const { publishChildWork, readChildWork, readChildWorkRecords, readChildWorkHandles } = sink
  return {
    publish: (summary, subject) => {
      if (!isPeerRecord(getRecord(subject.sessionId))) {
        sink.publish(summary, subject)
      }
    },
    forget: (subject) => sink.forget(subject),
    ...(publishChildWork ? { publishChildWork: publishChildWork.bind(sink) } : {}),
    ...(readChildWork ? { readChildWork: readChildWork.bind(sink) } : {}),
    ...(readChildWorkRecords ? { readChildWorkRecords: readChildWorkRecords.bind(sink) } : {}),
    ...(readChildWorkHandles ? { readChildWorkHandles: readChildWorkHandles.bind(sink) } : {})
  }
}

/** Closing a live peer's tab only hides it: its session, and any turn it runs, carries on. */
export function tabCloseKeepsSession(
  record: { peerOf?: AgentSessionPeerOf } | null | undefined
): boolean {
  return isLivePeer(record?.peerOf)
}

/** A consult item as a fork keeps it: nothing in the fork will finish a card or round that was
 *  still running, so it is settled as stopped. */
export function settledForFork(body: AgentJournalItemBody): AgentJournalItemBody {
  if (body.kind === 'peer-card' && body.state === 'running') {
    return {
      ...body,
      state: body.reply ? 'incomplete' : 'failed',
      activity: null,
      failure: { reason: 'stopped', detail: 'The chat was forked while this ran.', resetsAt: null },
      finishedAt: body.finishedAt ?? body.startedAt
    }
  }
  if (body.kind === 'debate-round' && body.state !== 'finished' && body.state !== 'stopped') {
    return { ...body, state: 'stopped' }
  }
  return body
}

/** What closing a chat reads of the chat host. */
export type ChatTabCloseHost = {
  deps: {
    store: { getRecord: (sessionId: string) => { peerOf?: AgentSessionPeerOf } | null }
    logger: Pick<StructuredAgentSessionLogger, 'warn'>
  }
  consultLifecycle: ConsultSessionLifecycle | null
}

/** Closes a chat's session: an owner's close of a live peer's tab leaves it running, since only
 *  Start fresh ends it, and an owner's close of a lead also stops its consults, without waiting. */
export async function endClosedChatTabSession(
  host: ChatTabCloseHost,
  sessionId: string,
  cause: StructuredAgentSessionCloseCause,
  closeSession: (
    sessionId: string,
    cause: StructuredAgentSessionCloseCause,
    admit?: () => boolean
  ) => Promise<void>,
  admit?: () => boolean
): Promise<void> {
  // an evict still closes a live peer's child: retiring a peer stops it that way
  const record = host.deps.store.getRecord(sessionId)
  if (cause === 'user-close' && tabCloseKeepsSession(record)) {
    return
  }
  const ended = Promise.withResolvers<void>()
  if (cause === 'user-close' && host.consultLifecycle && !isPeerRecord(record)) {
    void host.consultLifecycle.leadClosed(sessionId, ended.promise).catch((error: unknown) => {
      host.deps.logger.warn('consults of a closed chat could not be stopped', {
        scope: 'consult',
        sessionId,
        error
      })
    })
  }
  try {
    await closeSession(sessionId, cause, admit)
  } finally {
    ended.resolve()
  }
}

/**
 * The lead's peer cards, debate rounds and Open markers through the end of the turn `fromItemId`
 * is in (the stretch a seeded fork replays), for a fork that copies the provider conversation
 * natively and so replays no journal. Each takes an identity scoped to the fork, so nothing in the
 * source chat ever revises it; an Open marker's id moves with it, so the fork resolves its own copy.
 */
export function forkedConsultItems(
  items: readonly AgentJournalRenderItem[],
  fromItemId: string | undefined,
  forkSessionId: string
): JournalReplacementItem[] {
  const from = fromItemId ? items.findIndex((item) => item.itemId === fromItemId) : -1
  let end = from === -1 ? items.length : from + 1
  const opensTurn = (item: AgentJournalRenderItem): boolean =>
    isRootAgentJournalItem(item) &&
    ((item.body.kind === 'message' && item.body.role === 'user') || item.body.kind === 'switch')
  for (let next = items[end]; from !== -1 && next && !opensTurn(next); next = items[end]) {
    end += 1
  }
  return items.slice(0, end).flatMap((item): JournalReplacementItem[] => {
    const body = settledForFork(item.body)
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
  /** The lead's chat is being closed by its owner; `ended` settles once its program is gone too. */
  leadClosed: (leadSessionId: string, ended?: Promise<void>) => Promise<void>
  /** A debate runs in the chat, so an owner's message there is an interjection, not a turn. */
  debateRunning: (leadSessionId: string) => boolean
  /** What a chat that goes on with the lead's request has to have out of the way first. */
  replacement: LeadReplacement
  /** What this chat may hand to specialists; null for one that works for another chat. */
  delegationOf?: (sessionId: string) => ChatDelegation | null
  /** The person doesn't let the chats of `agent` delegate any more. */
  delegationTurnedOff?: (agent: string) => void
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
  service: Pick<HostConsultService, 'engine' | 'debates' | 'cancelInFlight' | 'closeLead'>
): ConsultSessionLifecycle {
  const { engine } = service
  return {
    debateRunning: (leadSessionId) => service.debates.running(leadSessionId) !== null,
    replacement: createLeadReplacement(service),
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
          // replies or notes queued for the lead may belong to the cut branch
          forgetConsultLeadDelivery(leadSessionId)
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
