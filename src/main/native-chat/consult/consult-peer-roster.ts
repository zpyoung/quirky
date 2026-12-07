// Which peers a chat on this host may consult: saved peers, then one ad hoc row per eligible
// harness, each marked with why it can't be used here when it can't.

import type { AgentSessionAgentAvailability } from '../../../shared/agent-session-agent-availability'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { switchItemAgentLabel } from '../../../shared/agent-session-switch-item'
import {
  isPeerEligibleAgent,
  PEER_ELIGIBLE_AGENTS
} from '../../../shared/consult/consult-peer-eligibility'
import {
  normalizeSavedPeers,
  peerColorForKey,
  resolvePeerRef,
  resolveSavedPeer,
  type PeerRefOrName,
  type ResolvedPeer,
  type SavedPeer
} from '../../../shared/consult/consult-saved-peer'
import type {
  ConsultRefusalReason,
  ConsultRosterPeer
} from '../../../shared/rpc-contract/consult-params'

export type PeerAvailability = (agent: StructuredAgentId) => AgentSessionAgentAvailability | null

/** Why the harness can't run a peer on this host, in words; null when it can or wasn't checked. */
export function peerUnavailableReason(
  agent: StructuredAgentId,
  availability: PeerAvailability
): string | null {
  const verdict = availability(agent)
  if (verdict?.state !== 'refused') {
    return null
  }
  const label = switchItemAgentLabel(agent)
  const reason = verdict.reason ?? ''
  if (reason === 'agent' || reason === 'not-installed') {
    return `${label} isn't installed on this host`
  }
  if (reason === 'signed-out' || reason === 'not-signed-in') {
    return `${label} is signed out on this host`
  }
  return `${label} isn't available on this host`
}

export function savedPeersFrom(settings: { consultPeers?: unknown }): SavedPeer[] {
  return normalizeSavedPeers(settings.consultPeers)
}

export type PeerResolution =
  | { ok: true; peer: ResolvedPeer }
  | { ok: false; reason: ConsultRefusalReason; detail: string }

export function resolveConsultPeer(
  ref: PeerRefOrName,
  savedPeers: readonly SavedPeer[],
  availability: PeerAvailability
): PeerResolution {
  const peer = resolvePeerRef(ref, savedPeers)
  if (!peer) {
    const named = ref.kind === 'name' ? ref.name : ref.kind === 'saved' ? ref.peerId : ref.model
    return {
      ok: false,
      reason: 'peer-unknown',
      detail: `No peer named ${named}.`
    }
  }
  if (!isPeerEligibleAgent(peer.agent)) {
    return {
      ok: false,
      reason: 'peer-ineligible',
      detail: `${switchItemAgentLabel(peer.agent)} can't be consulted as a peer.`
    }
  }
  const unavailable = peerUnavailableReason(peer.agent, availability)
  if (unavailable) {
    return {
      ok: false,
      reason: 'peer-unavailable',
      detail: `${peer.name}: ${unavailable}.`
    }
  }
  return { ok: true, peer }
}

/** Saved peers in settings order, then the ad hoc rows: `model` empty, the client picks one. */
export function consultRoster(
  savedPeers: readonly SavedPeer[],
  availability: PeerAvailability
): ConsultRosterPeer[] {
  const saved = savedPeers.map((peer) => {
    const resolved = resolveSavedPeer(peer)
    return {
      ...resolved,
      unavailableReason: peerUnavailableReason(resolved.agent, availability)
    }
  })
  const adHoc = [...PEER_ELIGIBLE_AGENTS].map((agent) => {
    const key = `ad-hoc:${agent}/`
    return {
      key,
      name: `${agent}/`,
      agent,
      model: '',
      effort: null,
      color: peerColorForKey(key),
      saved: false,
      unavailableReason: peerUnavailableReason(agent, availability)
    }
  })
  return [...saved, ...adHoc]
}
