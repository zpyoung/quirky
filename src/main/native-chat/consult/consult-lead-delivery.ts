// What the lead is told on its next conversational send, ahead of the words: the replies to the
// owner's `@@` message it is answering, a peer reply a Retry produced after the lead stopped
// waiting, and the Open markers the owner resolved since. The journal keeps the owner's words;
// only the adapter sees the rest.

import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalItemIdentity,
  type AgentJournalMessageItem,
  type AgentJournalRenderItem,
  type AgentJournalSubmission
} from '../../../shared/agent-session-journal-types'
import {
  openPointIdentity,
  type AgentJournalOpenPointItem
} from '../../../shared/consult/consult-journal-items'
import { isConversationalHandoffSend } from '../harness-switch/harness-switch-handoff-delivery'
import type { JournalItemAppendOptions } from '../agent-session-journal/journal-store-contracts'
import type { OweCarriedContextAgain } from '../agent-session-wire/structured-agent-session-carried-context'
import type { QueuedMessageRow } from '../agent-session-journal/queued-message-table'
import { submissionQueuedCardIds } from '../agent-session-journal/submission-queued-cards'

/** The replies an owner's `@@` message is delivered with. */
type OwnerConsultDelivery = {
  consultId: string
  /** The send's operation id, which its queued card keeps through an edit or a Send all. */
  messageId: string
  ownerText: string
  replies: string
}

const ownerDeliveries = new Map<string, OwnerConsultDelivery[]>()
type LeadNote = { id: string; text: string; onSent?: () => void }

const leadNotes = new Map<string, LeadNote[]>()

/** Holds the replies for the lead turn that carries the owner's message. */
export function queueOwnerConsultDelivery(
  leadSessionId: string,
  delivery: OwnerConsultDelivery
): void {
  ownerDeliveries.set(leadSessionId, [...(ownerDeliveries.get(leadSessionId) ?? []), delivery])
}

/** Puts `context` ahead of the lead send `messageId`, as a debate turn's instruction rides a
 *  short message the chat shows. */
export function queueLeadTurnContext(
  leadSessionId: string,
  delivery: { id: string; messageId: string; words: string; context: string }
): void {
  queueOwnerConsultDelivery(leadSessionId, {
    consultId: delivery.id,
    messageId: delivery.messageId,
    ownerText: delivery.words,
    replies: delivery.context
  })
}

/** Drops replies a send no longer carries, such as one refused before it reached the lead. */
export function dropOwnerConsultDelivery(leadSessionId: string, consultId: string): void {
  dropDeliveries(leadSessionId, (delivery) => delivery.consultId === consultId)
}

/** Drops the replies a deleted card held, so a later message with its words never takes them. */
export function dropDeletedCardDelivery(leadSessionId: string, messageId: string): void {
  dropDeliveries(leadSessionId, (delivery) => delivery.messageId === messageId)
}

function dropDeliveries(
  leadSessionId: string,
  dropped: (delivery: OwnerConsultDelivery) => boolean
): void {
  const kept = (ownerDeliveries.get(leadSessionId) ?? []).filter((delivery) => !dropped(delivery))
  if (kept.length > 0) {
    ownerDeliveries.set(leadSessionId, kept)
  } else {
    ownerDeliveries.delete(leadSessionId)
  }
}

/** Holds a note for the lead's next conversational send, whatever it is; `onSent` says that the
 *  lead's agent took it. */
export function queueLeadNote(
  leadSessionId: string,
  id: string,
  text: string,
  onSent?: () => void
): void {
  const notes = (leadNotes.get(leadSessionId) ?? []).filter((note) => note.id !== id)
  leadNotes.set(leadSessionId, [...notes, { id, text, ...(onSent ? { onSent } : {}) }])
}

/** Takes a note back that the lead is told some other way. */
export function dropLeadNote(leadSessionId: string, id: string): void {
  const kept = (leadNotes.get(leadSessionId) ?? []).filter((note) => note.id !== id)
  if (kept.length > 0) {
    leadNotes.set(leadSessionId, kept)
  } else {
    leadNotes.delete(leadSessionId)
  }
}

/** Drops everything a lead is owed, for a chat that ended or was rewound past it. */
export function forgetConsultLeadDelivery(leadSessionId: string): void {
  ownerDeliveries.delete(leadSessionId)
  leadNotes.delete(leadSessionId)
}

export type ConsultLeadDeliveryContext = {
  sessionId: string
  journal: {
    visitItems(visit: (itemId: string, sequence: number, body: AgentJournalItemBody) => void): void
    item(itemId: string): Pick<AgentJournalRenderItem, 'turnScope' | 'body'> | null
    appendItem(
      identity: AgentJournalItemIdentity,
      body: AgentJournalItemBody,
      options: JournalItemAppendOptions
    ): Promise<unknown>
    queuedMessages: { list(): readonly Pick<QueuedMessageRow, 'messageId' | 'consumedAs'>[] }
  }
  fence: number
}

type ConsultLeadSubmission = Pick<AgentJournalSubmission, 'clientMessageId' | 'queuedMessageId'>

export type AttachedConsultContext = {
  body: AgentJournalMessageItem
  /** Records what was delivered; for a dispatch the adapter took. */
  markSent: () => Promise<OweCarriedContextAgain>
}

function wordsOf(body: AgentJournalMessageItem): string {
  return body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

function withContextText(body: AgentJournalMessageItem, context: string): AgentJournalMessageItem {
  const words = wordsOf(body)
  return {
    ...body,
    blocks: [
      { type: 'text', text: words ? `${context}\n\n${words}` : context },
      ...body.blocks.filter((block) => block.type !== 'text')
    ]
  }
}

export function openPointResolutionLine(point: AgentJournalOpenPointItem): string | null {
  switch (point.state) {
    case 'sided-peer':
      return `The owner sided with ${point.peerName} on: ${point.text}`
    case 'sided-lead':
      return `The owner sided with you over ${point.peerName} on: ${point.text}`
    case 'open':
    case 'dismissed':
      return null
  }
}

/**
 * The consult context to put in front of `delivered`; null when the lead is owed none or `sent`
 * is not a send that takes it. `sent` is the body as the engine reads it, before anything else
 * is put in front of it.
 */
export function attachConsultContext(
  ctx: ConsultLeadDeliveryContext,
  sent: AgentJournalMessageItem,
  delivered: AgentJournalMessageItem,
  submission: ConsultLeadSubmission
): AttachedConsultContext | null {
  try {
    return consultContextFor(ctx, sent, delivered, submission)
  } catch {
    // every chat's sends pass through here; a consult fault must never fail one
    return null
  }
}

/** The deliveries `submission` carries, in queue order. A send matching none by id is matched by
 *  its words, as when the owner resends a refused message under a new id. */
function ownerDeliveriesFor(
  ctx: ConsultLeadDeliveryContext,
  submission: ConsultLeadSubmission,
  words: string
): OwnerConsultDelivery[] {
  const owed = ownerDeliveries.get(ctx.sessionId)
  if (!owed) {
    return []
  }
  const messageIds = new Set([
    submission.clientMessageId,
    ...submissionQueuedCardIds(ctx.journal.queuedMessages, submission)
  ])
  const carried = [...messageIds].flatMap((id) => owed.filter(({ messageId }) => messageId === id))
  return carried.length > 0
    ? carried
    : owed.filter(({ ownerText }) => ownerText === words).slice(0, 1)
}

function consultContextFor(
  ctx: ConsultLeadDeliveryContext,
  sent: AgentJournalMessageItem,
  delivered: AgentJournalMessageItem,
  submission: ConsultLeadSubmission
): AttachedConsultContext | null {
  if (!isConversationalHandoffSend(sent, undefined)) {
    return null
  }
  const owed = ownerDeliveriesFor(ctx, submission, wordsOf(sent))
  const notes = leadNotes.get(ctx.sessionId) ?? []
  const found: { sequence: number; body: AgentJournalOpenPointItem; line: string }[] = []
  ctx.journal.visitItems((_itemId, sequence, body) => {
    const line =
      body.kind === 'open-point' && !body.deliveredToLead ? openPointResolutionLine(body) : null
    if (line && body.kind === 'open-point') {
      found.push({ sequence, body, line })
    }
  })
  const resolved = found.toSorted((a, b) => a.sequence - b.sequence)
  const sections = [
    ...owed.map((delivery) => delivery.replies),
    ...notes.map((note) => note.text),
    ...(resolved.length > 0
      ? [`Open points the owner resolved:\n${resolved.map(({ line }) => `- ${line}`).join('\n')}`]
      : [])
  ]
  if (sections.length === 0) {
    return null
  }
  return {
    body: withContextText(delivered, sections.join('\n\n')),
    markSent: async () => {
      for (const { consultId } of owed) {
        dropOwnerConsultDelivery(ctx.sessionId, consultId)
      }
      const delivered = new Set(notes.map((note) => note.id))
      const remaining = (leadNotes.get(ctx.sessionId) ?? []).filter(
        (note) => !delivered.has(note.id)
      )
      if (remaining.length > 0) {
        leadNotes.set(ctx.sessionId, remaining)
      } else {
        leadNotes.delete(ctx.sessionId)
      }
      notes.forEach(({ onSent }) => onSent?.())
      for (const { body } of resolved) {
        const identity = openPointIdentity(body.openPointId)
        const current = ctx.journal.item(agentJournalItemKey(identity))
        await ctx.journal
          .appendItem(
            identity,
            { ...body, deliveredToLead: true },
            {
              fence: ctx.fence,
              turnScope: current?.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE
            }
          )
          .catch(() => undefined)
      }
      return async (fence) => {
        oweAgain(ownerDeliveries, ctx.sessionId, owed, (delivery) => delivery.consultId)
        oweAgain(leadNotes, ctx.sessionId, notes, (note) => note.id)
        for (const { body } of resolved) {
          const identity = openPointIdentity(body.openPointId)
          const current = ctx.journal.item(agentJournalItemKey(identity))
          if (current?.body.kind === 'open-point' && current.body.deliveredToLead) {
            await ctx.journal.appendItem(
              identity,
              { ...current.body, deliveredToLead: false },
              { fence, turnScope: current.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE }
            )
          }
        }
      }
    }
  }
}

/** Puts `returned` back ahead of what the lead has been owed since, which wins under the same id. */
function oweAgain<T>(
  held: Map<string, T[]>,
  leadSessionId: string,
  returned: readonly T[],
  idOf: (entry: T) => string
): void {
  const since = held.get(leadSessionId) ?? []
  const ids = new Set(since.map(idOf))
  const entries = [...returned.filter((entry) => !ids.has(idOf(entry))), ...since]
  if (entries.length > 0) {
    held.set(leadSessionId, entries)
  }
}
