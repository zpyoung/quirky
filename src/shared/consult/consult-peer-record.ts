// `peerOf` on an agent-session record: present exactly when the session serves as another chat's
// peer. Every read-only and unattended rule keys on it, read fresh from the store.

import type { DelegatedTaskGrant } from '../delegation/delegated-task'
import type { StructuredAgentId } from '../agent-session-provider-handle'
import { isStructuredAgentId } from '../agent-session-provider-handle-encoding'
import type { PeerColorToken } from './consult-saved-peer'

/** Who the peer was when its session was created; cards keep it even after the saved peer
 *  changes or is deleted. */
export type AgentSessionPeerSnapshot = {
  name: string
  agent: StructuredAgentId
  model: string
  effort: string | null
  color: PeerColorToken
  harnessVersion: string | null
}

export type AgentSessionPeerOf = {
  leadSessionId: string
  /** `ResolvedPeer.key`. */
  peerKey: string
  peer: AgentSessionPeerSnapshot
  /** The newest lead journal item already sent to this peer: where the next catch-up starts. */
  lastContextItemId: string | null
  /** Set by Start fresh, rewind and fork exclusion. A retired peer is never reused. */
  retiredAt: number | null
  /** Present when the lead delegated one bounded task to it; what its program may do. */
  task?: DelegatedTaskGrant
}

const MAX_PEER_RECORD_STRING = 512

function boundedString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_PEER_RECORD_STRING
}

function nullableBoundedString(value: unknown): boolean {
  return value === null || boundedString(value)
}

function isPeerSnapshot(value: unknown): value is AgentSessionPeerSnapshot {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const peer: Partial<Record<keyof AgentSessionPeerSnapshot, unknown>> = value
  return (
    boundedString(peer.name) &&
    isStructuredAgentId(peer.agent) &&
    boundedString(peer.model) &&
    nullableBoundedString(peer.effort) &&
    // open vocabulary: a palette token a newer build added must not make the record unreadable
    boundedString(peer.color) &&
    nullableBoundedString(peer.harnessVersion)
  )
}

/** The stored shape. Strict on structure, open on vocabulary: a newer build's color still reads. */
export function isAgentSessionPeerOf(value: unknown): value is AgentSessionPeerOf {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const peerOf: Partial<Record<keyof AgentSessionPeerOf, unknown>> = value
  return (
    boundedString(peerOf.leadSessionId) &&
    boundedString(peerOf.peerKey) &&
    isPeerSnapshot(peerOf.peer) &&
    nullableBoundedString(peerOf.lastContextItemId) &&
    (peerOf.retiredAt === null ||
      (typeof peerOf.retiredAt === 'number' && Number.isSafeInteger(peerOf.retiredAt))) &&
    // a grant this build can't read refuses the launch, not the record
    (peerOf.task === undefined || (typeof peerOf.task === 'object' && peerOf.task !== null))
  )
}

/** A peer the consult service may still send to. */
export function isLivePeer(peerOf: AgentSessionPeerOf | undefined): peerOf is AgentSessionPeerOf {
  return peerOf !== undefined && peerOf.retiredAt === null
}
