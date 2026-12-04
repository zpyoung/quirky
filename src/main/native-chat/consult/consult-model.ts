// The state of one consult in flight, shared by the service methods, the peer runs and the wait.

import type {
  AgentJournalMessageItem,
  AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import type { AgentJournalPeerCardItem } from '../../../shared/consult/consult-journal-items'
import type { ResolvedPeer } from '../../../shared/consult/consult-saved-peer'
import type { ConsultRefusalReason } from '../../../shared/rpc-contract/consult-params'
import type { ConsultBudgetCharge } from './consult-budget'

export type ConsultPeerCard = AgentJournalPeerCardItem & { peerKey: string }

/** One peer of one consult. */
export type PeerRun = {
  peer: ResolvedPeer
  sessionId: string | null
  card: ConsultPeerCard | null
  /** Present while the peer works; aborting it stops the peer. */
  stop: AbortController | null
  /** Charged against the budget; refunded if the peer fails. */
  charge: ConsultBudgetCharge | null
  fresh: boolean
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
  changed: Set<() => void>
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
