// How the `@@` picker reads the host's consult roster, shared by the desktop composer and the phone.
// Pure: no platform imports.

import type { ConsultRosterPeer } from '../rpc-contract/consult-params'

/** The host's row for a harness the owner can consult ad hoc: unsaved and not yet bound to a model. */
export function isAdHocHarnessRow(peer: ConsultRosterPeer): boolean {
  return !peer.saved && peer.model === ''
}

/** Saved peers ordered by how well they match `query`: name prefix, then name substring, then the
 *  rest. Never filters, so `@@s` still offers every peer; ties keep their saved order. */
export function rankSavedPeers<T extends { name: string }>(
  peers: readonly T[],
  query: string
): T[] {
  const wanted = query.toLowerCase()
  const tier = (name: string): number => {
    const lower = name.toLowerCase()
    return lower.startsWith(wanted) ? 0 : lower.includes(wanted) ? 1 : 2
  }
  return peers
    .map((peer, index) => ({ peer, index, tier: tier(peer.name) }))
    .sort((a, b) => a.tier - b.tier || a.index - b.index)
    .map(({ peer }) => peer)
}

/** The model ids the `@@<harness>/<model>` grammar can spell. */
const SPELLABLE_MODEL = /^[A-Za-z0-9._:-]*[A-Za-z0-9]$/

/** Whether `@@<harness>/<model>` can name this model id, so the picker may offer it. */
export function isSpellablePeerModel(modelId: string): boolean {
  return SPELLABLE_MODEL.test(modelId)
}
