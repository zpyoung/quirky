// The three journal item kinds consults and debates write into the LEAD's journal. Each keeps one
// item per identity and is revised in place by re-appending it. A client without
// `AGENT_SESSION_CONSULT_ITEMS_CAPABILITY` is sent a status row worded by the downgrade functions.

import { z } from 'zod'
import type { AgentJournalItemIdentity } from '../agent-session-journal-types'
import { openEnum } from '../zod-salvage'
import type { AgentSessionPeerSnapshot } from './consult-peer-record'
import { PEER_COLOR_TOKENS } from './consult-saved-peer'

export const CONSULT_ITEM_KINDS = ['peer-card', 'debate-round', 'open-point'] as const
export type ConsultItemKind = (typeof CONSULT_ITEM_KINDS)[number]

export function isConsultItemKind(kind: string): kind is ConsultItemKind {
  return CONSULT_ITEM_KINDS.some((each) => each === kind)
}

export const PEER_CARD_STATES = ['running', 'replied', 'failed', 'incomplete'] as const
export const PEER_FAILURE_REASONS = [
  'rate-limited',
  'crashed',
  'timed-out',
  'context-limit',
  'unavailable',
  'stopped'
] as const
export const DEBATE_ROUND_STATES = [
  'running',
  'wrapping-up',
  'paused',
  'finished',
  'stopped'
] as const
export const DEBATE_DECISION_STATES = ['available', 'unavailable', 'saved'] as const
export const OPEN_POINT_SOURCES = ['lead', 'owner', 'debate-check'] as const
export const OPEN_POINT_STATES = ['open', 'sided-lead', 'sided-peer', 'dismissed'] as const

export type PeerCardState = (typeof PEER_CARD_STATES)[number]
export type PeerFailureReason = (typeof PEER_FAILURE_REASONS)[number]
export type DebateRoundState = (typeof DEBATE_ROUND_STATES)[number]
export type OpenPointState = (typeof OPEN_POINT_STATES)[number]

/** One peer's reply to one consult, or to one debate turn. */
export type AgentJournalPeerCardItem = {
  kind: 'peer-card'
  consultId: string
  peerSessionId: string
  /** `ResolvedPeer.key`, which Retry, Stop and Start fresh name. Absent on items an older host
   *  wrote. */
  peerKey?: string
  peer: AgentSessionPeerSnapshot
  askedBy: 'lead' | 'owner'
  /** The lead's short model name for "asked by <lead>". Absent on items an older host wrote, and
   *  on an owner's consult. */
  askedByLabel?: string
  brief: string
  debate: { debateId: string; round: number; check: boolean } | null
  state: PeerCardState
  activity: string | null
  reply: string | null
  failure: { reason: PeerFailureReason; detail: string; resetsAt: number | null } | null
  usage: {
    inputTokens: number
    outputTokens: number
    costUsd: number | null
    /** Absent when the harness doesn't call its cost an estimate, and on older hosts' items. */
    costQuality?: 'estimated'
  } | null
  /** The previous session's model, on the first card after a fresh session changed it. */
  modelChangedFrom: string | null
  startedAt: number
  finishedAt: number | null
}

/** One round of a debate, mirroring the lead record's `debate` for display. */
export type AgentJournalDebateRoundItem = {
  kind: 'debate-round'
  debateId: string
  peerName: string
  topic: string
  round: number
  rounds: number
  state: DebateRoundState
  summaryItemId: string | null
  decision: {
    state: (typeof DEBATE_DECISION_STATES)[number]
    decisionId: string | null
    reason: string | null
  }
}

/** A point the lead and a peer disagree on, until the owner sides or dismisses it. */
export type AgentJournalOpenPointItem = {
  kind: 'open-point'
  openPointId: string
  peerName: string
  text: string
  source: (typeof OPEN_POINT_SOURCES)[number]
  sourceItemId: string | null
  state: OpenPointState
  resolvedAt: number | null
  deliveredToLead: boolean
}

export type AgentJournalConsultItem =
  | AgentJournalPeerCardItem
  | AgentJournalDebateRoundItem
  | AgentJournalOpenPointItem

const Id = z.string().min(1)
const Time = z.number()
const Count = z.number().int().nonnegative()

// Each fallback is inert: an unknown state never reads as running or as waiting on the owner.
const PeerSnapshot = z.object({
  name: z.string(),
  agent: z.string(),
  model: z.string(),
  effort: z.string().nullable(),
  color: openEnum(PEER_COLOR_TOKENS, 'peer-1'),
  harnessVersion: z.string().nullable()
})

export const CONSULT_ITEM_ARMS = [
  z.object({
    kind: z.literal('peer-card'),
    consultId: Id,
    peerSessionId: Id,
    peerKey: Id.optional(),
    peer: PeerSnapshot,
    askedBy: openEnum(['lead', 'owner'] as const, 'lead'),
    askedByLabel: z.string().optional(),
    brief: z.string(),
    debate: z.object({ debateId: Id, round: Count, check: z.boolean() }).nullable(),
    state: openEnum(PEER_CARD_STATES, 'incomplete'),
    activity: z.string().nullable(),
    reply: z.string().nullable(),
    failure: z
      .object({
        reason: openEnum(PEER_FAILURE_REASONS, 'unavailable'),
        detail: z.string(),
        resetsAt: Time.nullable()
      })
      .nullable(),
    usage: z
      .object({
        inputTokens: Count,
        outputTokens: Count,
        costUsd: Time.nullable(),
        costQuality: z.literal('estimated').optional().catch(undefined)
      })
      .nullable(),
    modelChangedFrom: z.string().nullable(),
    startedAt: Time,
    finishedAt: Time.nullable()
  }),
  z.object({
    kind: z.literal('debate-round'),
    debateId: Id,
    peerName: z.string(),
    topic: z.string(),
    round: Count,
    rounds: Count,
    state: openEnum(DEBATE_ROUND_STATES, 'stopped'),
    summaryItemId: z.string().nullable(),
    decision: z.object({
      state: openEnum(DEBATE_DECISION_STATES, 'unavailable'),
      decisionId: z.string().nullable(),
      reason: z.string().nullable()
    })
  }),
  z.object({
    kind: z.literal('open-point'),
    openPointId: Id,
    peerName: z.string(),
    text: z.string(),
    source: openEnum(OPEN_POINT_SOURCES, 'lead'),
    sourceItemId: z.string().nullable(),
    state: openEnum(OPEN_POINT_STATES, 'dismissed'),
    resolvedAt: Time.nullable(),
    deliveredToLead: z.boolean()
  })
] as const

export function peerCardIdentity(consultId: string, peerKey: string): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `consult:${consultId}:${peerKey}` }
}

export function debateRoundIdentity(debateId: string, round: number): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `debate:${debateId}:round:${round}` }
}

export function openPointIdentity(openPointId: string): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `open-point:${openPointId}` }
}

const DOWNGRADE_REPLY_CHARS = 300

export function peerCardDowngradeText(
  item: Pick<AgentJournalPeerCardItem, 'peer' | 'state' | 'reply' | 'failure'>
): string {
  const peer = item.peer.name
  const reply = (item.reply ?? '').slice(0, DOWNGRADE_REPLY_CHARS)
  switch (item.state) {
    case 'running':
      return `${peer} is replying…`
    case 'replied':
      return `${peer} replied: ${reply}`
    case 'failed':
      return `${peer} failed: ${item.failure?.detail ?? ''}`
    case 'incomplete':
      return `${peer} replied (incomplete): ${reply}`
  }
}

export function debateRoundDowngradeText(
  item: Pick<AgentJournalDebateRoundItem, 'peerName' | 'round' | 'rounds' | 'state'>
): string {
  return `Debate with ${item.peerName} · round ${item.round} of ${item.rounds} (${item.state})`
}

export function openPointDowngradeText(
  item: Pick<AgentJournalOpenPointItem, 'peerName' | 'text' | 'state'>
): string {
  switch (item.state) {
    case 'open':
      return `Open: ${item.text}`
    case 'sided-lead':
      return `Resolved: sided with the lead on ${item.text}`
    case 'sided-peer':
      return `Resolved: sided with ${item.peerName} on ${item.text}`
    case 'dismissed':
      return `Dismissed: ${item.text}`
  }
}

export function consultItemDowngradeText(item: AgentJournalConsultItem): string {
  switch (item.kind) {
    case 'peer-card':
      return peerCardDowngradeText(item)
    case 'debate-round':
      return debateRoundDowngradeText(item)
    case 'open-point':
      return openPointDowngradeText(item)
  }
}
