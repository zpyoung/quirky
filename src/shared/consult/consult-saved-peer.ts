// A peer is either saved in Settings > Peers or named ad hoc as `<harness>/<model>`. Both resolve
// to one `ResolvedPeer`, whose `key` is the identity of "one session per chat and peer".

import { z } from 'zod'
import type { StructuredAgentId } from '../agent-session-provider-handle'
import { isStructuredAgentId } from '../agent-session-provider-handle-encoding'
import { isTuiAgent } from '../tui-agent-config'
import type { DelegatedTaskGrant } from '../delegation/delegated-task'
import { isPeerEligibleAgent } from './consult-peer-eligibility'

export const PEER_COLOR_TOKENS = [
  'peer-1',
  'peer-2',
  'peer-3',
  'peer-4',
  'peer-5',
  'peer-6',
  'peer-7',
  'peer-8'
] as const
export type PeerColorToken = (typeof PEER_COLOR_TOKENS)[number]

export function isPeerColorToken(value: unknown): value is PeerColorToken {
  return PEER_COLOR_TOKENS.some((token) => token === value)
}

export const PEER_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/

/** Keeps an ad hoc key and name, `<agent>/<model>`, inside the record's 512-character fields. */
export const PEER_MODEL_MAX_LENGTH = 256
/** The longest effort a message's execution options carry. */
export const PEER_EFFORT_MAX_LENGTH = 64

export type SavedPeer = {
  id: string
  name: string
  agent: StructuredAgentId
  model: string
  effort: string | null
  /** Null takes the color derived from the peer's key. */
  color: PeerColorToken | null
}

export type PeerRef =
  | { kind: 'saved'; peerId: string }
  | { kind: 'ad-hoc'; agent: StructuredAgentId; model: string; effort: string | null }

/** What the CLI and `@@` hand the host: a name resolves against saved peers first, then as
 *  `<harness>/<model>`. */
export type PeerRefOrName = PeerRef | { kind: 'name'; name: string }

export type ResolvedPeer = {
  key: string
  name: string
  agent: StructuredAgentId
  model: string
  effort: string | null
  color: PeerColorToken
  saved: boolean
  /** A bounded task gets a session of its own, held to this grant. */
  task?: DelegatedTaskGrant
}

export function savedPeerKey(peerId: string): string {
  return `saved:${peerId}`
}

export function adHocPeerKey(agent: StructuredAgentId, model: string): string {
  return `ad-hoc:${agent}/${model}`
}

export function adHocPeerName(agent: StructuredAgentId, model: string): string {
  return `${agent}/${model}`
}

/** FNV-1a over the key: stable across builds and platforms, so a peer keeps its color everywhere. */
export function peerColorForKey(key: string): PeerColorToken {
  let hash = 0x811c9dc5
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return PEER_COLOR_TOKENS[hash % PEER_COLOR_TOKENS.length] ?? 'peer-1'
}

export function isPeerNameSyntax(name: string): boolean {
  return PEER_NAME_PATTERN.test(name)
}

/** A name that equals a harness id would make `@@claude` ambiguous. Checked on create and rename
 *  only: a peer saved before a harness of its name shipped stays usable until renamed. */
export function peerNameCollidesWithHarness(name: string): boolean {
  return isTuiAgent(name)
}

/** `quirky consult <name>` would run these subcommands instead of consulting the peer. Checked on
 *  create and rename only, like a harness collision. */
const CONSULT_SUBCOMMAND_NAMES: ReadonlySet<string> = new Set(['wait', 'open-point'])

export function peerNameIsConsultSubcommand(name: string): boolean {
  return CONSULT_SUBCOMMAND_NAMES.has(name)
}

export function resolveSavedPeer(peer: SavedPeer): ResolvedPeer {
  const key = savedPeerKey(peer.id)
  return {
    key,
    name: peer.name,
    agent: peer.agent,
    model: peer.model,
    effort: peer.effort,
    color: peer.color ?? peerColorForKey(key),
    saved: true
  }
}

export function resolveAdHocPeer(
  agent: StructuredAgentId,
  model: string,
  effort: string | null
): ResolvedPeer {
  const key = adHocPeerKey(agent, model)
  return {
    key,
    name: adHocPeerName(agent, model),
    agent,
    model,
    effort,
    color: peerColorForKey(key),
    saved: false
  }
}

function parseAdHocName(name: string): { agent: StructuredAgentId; model: string } | null {
  const slash = name.indexOf('/')
  if (slash <= 0) {
    return null
  }
  const agent = name.slice(0, slash)
  const model = name.slice(slash + 1)
  return isStructuredAgentId(agent) && model.length > 0 && model.length <= PEER_MODEL_MAX_LENGTH
    ? { agent, model }
    : null
}

/** The peer a reference names, or null when nothing matches. Eligibility and whether the harness
 *  is installed are the caller's separate checks. */
export function resolvePeerRef(
  ref: PeerRefOrName,
  savedPeers: readonly SavedPeer[]
): ResolvedPeer | null {
  switch (ref.kind) {
    case 'saved': {
      const saved = savedPeers.find((peer) => peer.id === ref.peerId)
      return saved ? resolveSavedPeer(saved) : null
    }
    case 'ad-hoc':
      return resolveAdHocPeer(ref.agent, ref.model, ref.effort)
    case 'name': {
      const saved = savedPeers.find((peer) => peer.name === ref.name)
      if (saved) {
        return resolveSavedPeer(saved)
      }
      const adHoc = parseAdHocName(ref.name)
      return adHoc ? resolveAdHocPeer(adHoc.agent, adHoc.model, null) : null
    }
  }
}

const MAX_SAVED_PEERS = 64
const MAX_PEER_FIELD_LENGTH = 512

const PeerField = z.string().min(1).max(MAX_PEER_FIELD_LENGTH)

const StoredSavedPeer = z.object({
  id: PeerField,
  name: z.string().regex(PEER_NAME_PATTERN),
  agent: z.string().refine(isStructuredAgentId).refine(isPeerEligibleAgent),
  model: z.string().min(1).max(PEER_MODEL_MAX_LENGTH),
  effort: z.unknown().optional(),
  color: z.unknown().optional()
})

function normalizeSavedPeer(value: unknown): SavedPeer | null {
  const parsed = StoredSavedPeer.safeParse(value)
  if (!parsed.success) {
    return null
  }
  const { id, name, agent, model, effort, color } = parsed.data
  return {
    id,
    name,
    agent,
    model,
    effort: typeof effort === 'string' && PeerField.safeParse(effort).success ? effort : null,
    // a token a newer build added reads as no choice, so the peer keeps its derived color
    color: isPeerColorToken(color) ? color : null
  }
}

/**
 * Saved peers as settings may hold them: hand-edited or written by another build. Drops an entry
 * with an invalid name, a repeated name or id, or an ineligible harness, and an unknown color
 * becomes null. Keeps a peer whose name now equals a harness id, so `@@name` still means it.
 */
export function normalizeSavedPeers(value: unknown): SavedPeer[] {
  if (!Array.isArray(value)) {
    return []
  }
  const peers: SavedPeer[] = []
  for (const entry of value) {
    const peer = normalizeSavedPeer(entry)
    if (
      peer &&
      !peers.some((kept) => kept.name === peer.name || kept.id === peer.id) &&
      peers.length < MAX_SAVED_PEERS
    ) {
      peers.push(peer)
    }
  }
  return peers
}
