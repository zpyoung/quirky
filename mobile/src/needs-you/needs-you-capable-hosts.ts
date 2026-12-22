import { NEEDS_YOU_CAPABILITY } from '../../../src/shared/avatar/avatar-capability'
import {
  createPersistedCapableHosts,
  selectCapableHostId,
  useConnectedHostCapabilityProbe
} from '../transport/persisted-capable-hosts'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'

const needsYouHosts = createPersistedCapableHosts('quirky.needsYou.capableHostIds')

/**
 * Records whether a paired host advertised `needs-you.v1` on its last readable status. The answer
 * is kept across launches so the Needs you tab stays while that host sleeps or is out of reach.
 */
export const recordNeedsYouCapability = needsYouHosts.record

/** The first paired host, in pairing order, that keeps a Needs you ledger; null when none does. */
export const selectNeedsYouHostId = selectCapableHostId

export const useNeedsYouCapableHostIds = needsYouHosts.useCapableHostIds

/** A paired host that advertises `needs-you.v1`, or null when none does. */
export function useNeedsYouHostId(pairedHostIds: readonly string[]): string | null {
  return selectNeedsYouHostId(pairedHostIds, useNeedsYouCapableHostIds())
}

/** Probes each connected host's capabilities and records which ones keep a Needs you ledger. */
export function useNeedsYouCapabilityProbe(
  clients: readonly { hostId: string; client: RpcClient; state: ConnectionState }[]
): void {
  useConnectedHostCapabilityProbe(clients, (hostId, capabilities) =>
    recordNeedsYouCapability(hostId, capabilities.includes(NEEDS_YOU_CAPABILITY))
  )
}
