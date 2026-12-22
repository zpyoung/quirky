import { useEffect, useState } from 'react'
import { AVATAR_RUNTIME_CAPABILITY } from '../../../src/shared/avatar/avatar-capability'
import { recordBotsCapability } from '../bots/bot-hosts'
import {
  createPersistedCapableHosts,
  selectCapableHostId,
  useConnectedHostCapabilityProbe
} from '../transport/persisted-capable-hosts'
import { loadHostCatalog } from '../transport/host-store'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'

const NO_HOSTS: readonly string[] = []

const avatarHosts = createPersistedCapableHosts('quirky.avatar.capableHostIds')

/**
 * Records whether a paired host advertised `avatar.v1` on its last readable status. The answer is
 * kept across launches so the Avatar tab stays while that host sleeps or is out of reach.
 */
export const recordAvatarCapability = avatarHosts.record

/** The host the avatar tab binds to: the first paired host, in pairing order, that runs an avatar. */
export const selectAvatarHostId = selectCapableHostId

export const useAvatarCapableHostIds = avatarHosts.useCapableHostIds

/** The avatar host among `pairedHostIds`, or null when none advertises `avatar.v1`. */
export function useAvatarHostId(pairedHostIds: readonly string[]): string | null {
  return selectAvatarHostId(pairedHostIds, useAvatarCapableHostIds())
}

/**
 * The avatar host among this phone's paired hosts, read from the stored catalog. `known` turns
 * true once both the catalog and the stored capabilities have loaded, so a null host is final.
 */
export function usePairedAvatarHostId(): {
  hostId: string | null
  known: boolean
  pairedHostIds: readonly string[]
} {
  const [pairedHostIds, setPairedHostIds] = useState<readonly string[] | null>(null)
  useEffect(() => {
    let stale = false
    void loadHostCatalog()
      .catch(() => [])
      .then((catalog) => {
        if (!stale) {
          setPairedHostIds(catalog.map((host) => host.id))
        }
      })
    return () => {
      stale = true
    }
  }, [])
  const hostId = useAvatarHostId(pairedHostIds ?? NO_HOSTS)
  const storeHydrated = avatarHosts.useHydrated()
  return {
    hostId,
    known: pairedHostIds !== null && storeHydrated,
    pairedHostIds: pairedHostIds ?? NO_HOSTS
  }
}

/** Probes each connected host's capabilities and records which ones run an avatar. */
export function useAvatarCapabilityProbe(
  clients: readonly { hostId: string; client: RpcClient; state: ConnectionState }[]
): void {
  useConnectedHostCapabilityProbe(clients, (hostId, capabilities) => {
    recordAvatarCapability(hostId, capabilities.includes(AVATAR_RUNTIME_CAPABILITY))
    recordBotsCapability(hostId, capabilities)
  })
}
