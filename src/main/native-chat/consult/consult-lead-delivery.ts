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
  type AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import {
  openPointIdentity,
  type AgentJournalOpenPointItem
} from '../../../shared/consult/consult-journal-items'
import { isConversationalHandoffSend } from '../harness-switch/harness-switch-handoff-delivery'
import type { JournalItemAppendOptions } from '../agent-session-journal/journal-store-contracts'

/** The replies an owner's `@@` message is delivered with, matched to the send by its words. */
type OwnerConsultDelivery = {
  consultId: string
  ownerText: string
  replies: string
}

const ownerDeliveries = new Map<string, OwnerConsultDelivery[]>()
const leadNotes = new Map<string, { id: string; text: string }[]>()

/** Holds the replies for the lead turn that carries the owner's message. */
export function queueOwnerConsultDelivery(
  leadSessionId: string,
  delivery: OwnerConsultDelivery
): void {
  ownerDeliveries.set(leadSessionId, [...(ownerDeliveries.get(leadSessionId) ?? []), delivery])
}

/** Drops replies a send no longer carries, such as one refused before it reached the lead. */
export function dropOwnerConsultDelivery(leadSessionId: string, consultId: string): void {
  const kept = (ownerDeliveries.get(leadSessionId) ?? []).filter(
    (delivery) => delivery.consultId !== consultId
  )
  if (kept.length > 0) {
    ownerDeliveries.set(leadSessionId, kept)
  } else {
    ownerDeliveries.delete(leadSessionId)
  }
}

/** Holds a note for the lead's next conversational send, whatever it is. */
export function queueLeadNote(leadSessionId: string, id: string, text: string): void {
  const notes = (leadNotes.get(leadSessionId) ?? []).filter((note) => note.id !== id)
  leadNotes.set(leadSessionId, [...notes, { id, text }])
}

export type ConsultLeadDeliveryContext = {
  sessionId: string
  journal: {
    snapshot(): { items: AgentJournalRenderItem[] }
    appendItem(
      identity: AgentJournalItemIdentity,
      body: AgentJournalItemBody,
      options: JournalItemAppendOptions
    ): Promise<unknown>
  }
  fence: number
}

export type AttachedConsultContext = {
  body: AgentJournalMessageItem
  /** Records what was delivered; for a dispatch the adapter took. */
  markSent: () => Promise<void>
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
  delivered: AgentJournalMessageItem
): AttachedConsultContext | null {
  if (!isConversationalHandoffSend(sent, undefined)) {
    return null
  }
  const words = wordsOf(sent)
  const owner = (ownerDeliveries.get(ctx.sessionId) ?? []).find(
    (delivery) => delivery.ownerText === words
  )
  const notes = leadNotes.get(ctx.sessionId) ?? []
  const resolved = ctx.journal.snapshot().items.flatMap((item) => {
    const line =
      item.body.kind === 'open-point' && !item.body.deliveredToLead
        ? openPointResolutionLine(item.body)
        : null
    return line && item.body.kind === 'open-point' ? [{ body: item.body, line }] : []
  })
  const sections = [
    ...(owner ? [owner.replies] : []),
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
      if (owner) {
        dropOwnerConsultDelivery(ctx.sessionId, owner.consultId)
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
      for (const { body } of resolved) {
        const identity = openPointIdentity(body.openPointId)
        const current = ctx.journal
          .snapshot()
          .items.find((item) => item.itemId === agentJournalItemKey(identity))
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
    }
  }
}
