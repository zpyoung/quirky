// The `mention` journal item: a ping a chat sent, or the display-only reply to a ping the user sent
// from it. Host-written, never sent to the provider. A client that predates it gets the status row
// `mentionItemDowngradeText` words.

import { z } from 'zod'
import type {
  AgentJournalItemIdentity,
  AgentJournalRenderItem
} from './agent-session-journal-types'
import type { AgentMentionDelivery, AgentMentionOrigin } from './agent-mention-types'

/** Client-declared: the client draws `mention` journal items. */
export const AGENT_SESSION_MENTION_ITEM_CAPABILITY = 'agent-session.mention-item.v1' as const

/** Longest ping text the host accepts. */
export const AGENT_MENTION_TEXT_MAX_LENGTH = 16_000

/** The other end of a ping, as it was when the item was written. */
export type AgentMentionPeer = {
  handle: string
  sessionId: string | null
  terminalHandle: string | null
  agent: string | null
  name: string | null
}

export type AgentJournalMentionItem = {
  kind: 'mention'
  /** `outgoing`: this chat sent it. `incoming`: a reply to a ping the user sent from this chat. */
  direction: 'outgoing' | 'incoming'
  pingId: string
  /** The ping this one answers. */
  replyTo?: string
  /** Who wrote the text: the person at this chat's composer, or an agent. */
  origin: AgentMentionOrigin
  /** Outgoing: the target. Incoming: the agent that replied. */
  peer: AgentMentionPeer
  text: string
  hop: number
  /** Outgoing only. The host rewrites it in place as the ping's fate changes. */
  delivery?: AgentMentionItemDelivery
  /** The exact journal records that can settle an outgoing structured ping. */
  structuredDelivery?: AgentMentionStructuredDelivery
  /** Only on a held PTY ping: its in-memory queue belongs to this host process. */
  terminalDeliveryOwner?: string
}

/**
 * Where an outgoing ping stands. The send's answer first, then `accepted` once a queued or held
 * ping reaches the agent, or `undelivered` once it is deleted from the target's queue or dropped
 * unsent. A reader draws a value it does not know as no status: a newer host may add more.
 */
export type AgentMentionItemDelivery =
  | Exclude<AgentMentionDelivery, 'shown'>
  | 'undelivered'
  | 'unknown'

const StructuredDeliverySchema = z.object({
  sessionId: z.string().min(1),
  targetEpoch: z.string().min(1),
  senderEpoch: z.string().min(1),
  kind: z.enum(['card', 'submission']),
  id: z.string().min(1)
})

export type AgentMentionStructuredDelivery = z.infer<typeof StructuredDeliverySchema>

const PeerSchema = z.object({
  handle: z.string().min(1),
  sessionId: z.string().nullable(),
  terminalHandle: z.string().nullable(),
  agent: z.string().nullable(),
  name: z.string().nullable()
})

export const AGENT_JOURNAL_MENTION_ITEM_ARM = z.object({
  kind: z.literal('mention'),
  direction: z.enum(['outgoing', 'incoming']),
  pingId: z.string().min(1),
  replyTo: z.string().min(1).optional(),
  origin: z.enum(['user', 'agent']),
  peer: PeerSchema,
  text: z.string(),
  hop: z.number().int().nonnegative(),
  // open, so a status a newer host adds never makes the whole item unreadable
  delivery: z.string().min(1).optional(),
  terminalDeliveryOwner: z.string().min(1).optional(),
  structuredDelivery: StructuredDeliverySchema.optional().catch(undefined)
})

export function outgoingMentionItemIdentity(pingId: string): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `mention:${pingId}` }
}

export function incomingMentionItemIdentity(pingId: string): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `mention-in:${pingId}` }
}

/** The explicit scope wins; only an unscoped mention needs the old host's clock boundary. */
export function isNativeChatBetweenTurnMention(
  item: Pick<AgentJournalRenderItem, 'body' | 'turnScope' | 'observedAt'>,
  completedAt: number | null | undefined
): boolean {
  return (
    item.body.kind === 'mention' &&
    (item.turnScope?.kind === 'thread' ||
      (item.turnScope === undefined && completedAt != null && item.observedAt >= completedAt))
  )
}

/** The status text an older client, and the phone's plain projection, draws for a mention item. */
export function mentionItemDowngradeText(
  item: Pick<AgentJournalMentionItem, 'direction' | 'peer' | 'text'>
): string {
  return item.direction === 'incoming'
    ? `@${item.peer.handle} replied: ${item.text}`
    : `To @${item.peer.handle}: ${item.text}`
}
