// The state of one consult in flight, shared by the service methods, the peer runs and the wait.

import type {
  AgentJournalMessageItem,
  AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import type { AgentJournalPeerCardItem } from '../../../shared/consult/consult-journal-items'
import type { ResolvedPeer } from '../../../shared/consult/consult-saved-peer'
import type { ConsultRefusalReason } from '../../../shared/rpc-contract/consult-params'
import type { DelegatedTaskGrant } from '../../../shared/delegation/delegated-task'
import type { ConsultBudgetCharge } from './consult-budget'
import type { PeerTurnResult } from './peer-turn-result'

export type ConsultPeerCard = AgentJournalPeerCardItem & { peerKey: string }

/** What a delegated task adds to a peer's run. */
export type DelegatedRun = {
  /** What the lead asked, as the card shows it. */
  question: string
  timeoutMs: number
  /** All its session is sent. Asked for once its session is there. */
  brief(): Promise<string>
  /** The grant its session is founded with, once what it needs is in place. */
  prepare(): Promise<DelegatedTaskGrant>
  started(sessionId: string): void
  /** Ends its program and takes what it left, before the card says that it is over. */
  finished(sessionId: string | null, result: PeerTurnResult): Promise<PeerTurnResult>
}

/** One peer of one consult. */
export type PeerRun = {
  peer: ResolvedPeer
  /** Never run twice: a second try is a task of its own. */
  task: DelegatedRun | null
  sessionId: string | null
  card: ConsultPeerCard | null
  /** Present while the peer works; aborting it stops the peer. */
  stop: AbortController | null
  /** Charged against the budget; refunded if the peer fails. */
  charge: ConsultBudgetCharge | null
  fresh: boolean
  /** Stopped before its turn began, as while an `@@` waits for the lead: it never starts. */
  stopRequested: boolean
}

export type Consult = {
  consultId: string
  leadSessionId: string
  askedBy: 'lead' | 'owner'
  /** What each peer is asked: the lead's brief, or the owner's words. */
  brief: string
  effort: string | null
  turnScope: AgentJournalTurnScope
  status: 'asking' | 'running' | 'done' | 'declined'
  runs: Map<string, PeerRun>
  /** The lead was handed the replies, by `wait` or with the owner's message. */
  reported: boolean
  owner: { text: string; images: AgentJournalMessageItem['blocks']; delivered: boolean } | null
  startedAt: number
  /** When it last reached `done` or `declined`; null while it runs or asks. */
  settledAt: number | null
  /** When the lead was last handed the outcome, by `wait` or with the owner's message. */
  handedAt: number | null
  changed: Set<() => void>
  /** The debate turn this consult is; null for an ordinary consult. */
  debate?: AgentJournalPeerCardItem['debate']
}

/** How long a consult the lead was handed stays answerable to a late wait or Retry. */
export const CONSULT_SETTLED_GRACE_MS = 30 * 60_000

/** Settled, handed to the lead, and past the grace since the later of the two. An `@@` consult the
 *  lead never got, still waiting on Retry or Continue to lead, never qualifies. */
export function isConsultForgettable(consult: Consult, now: number): boolean {
  if (!consult.reported || consult.settledAt === null || consult.handedAt === null) {
    return false
  }
  if (consult.owner && !consult.owner.delivered) {
    return false
  }
  return now - Math.max(consult.settledAt, consult.handedAt) >= CONSULT_SETTLED_GRACE_MS
}

export type Refusal = { ok: false; reason: ConsultRefusalReason; detail?: string }

export function refusal(reason: ConsultRefusalReason, detail?: string): Refusal {
  return { ok: false, reason, ...(detail === undefined ? {} : { detail }) }
}

/** The sender the host's operation ledger scopes a lead's consult sends under. */
export function consultCallerKey(leadSessionId: string): string {
  return `consult:${leadSessionId}`
}

export function notifyConsultChanged(consult: Consult): void {
  consult.changed.forEach((listener) => listener())
}
