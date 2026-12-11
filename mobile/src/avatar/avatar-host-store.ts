import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AVATAR_RUNTIME_CAPABILITY } from '../../../src/shared/avatar/avatar-capability'
import { recordBotsCapability } from '../bots/bot-hosts'
import { startRuntimeCapabilityProbe } from '../transport/runtime-capability-probe'
import { loadHostCatalog } from '../transport/host-store'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'

const STORAGE_KEY = 'quirky.avatar.capableHostIds'
const NO_HOSTS: readonly string[] = []

let capableHostIds: ReadonlySet<string> = new Set()
let hydrated = false
let hydration: Promise<void> | null = null
const refusedBeforeHydration = new Set<string>()
const listeners = new Set<() => void>()

function publish(next: ReadonlySet<string>): void {
  capableHostIds = next
  for (const listener of listeners) {
    listener()
  }
}

function hydrate(): Promise<void> {
  hydration ??= AsyncStorage.getItem(STORAGE_KEY)
    .then((raw) => {
      const stored: unknown = raw ? JSON.parse(raw) : []
      if (Array.isArray(stored)) {
        const ids = stored.filter(
          (id): id is string => typeof id === 'string' && !refusedBeforeHydration.has(id)
        )
        capableHostIds = new Set([...ids, ...capableHostIds])
      }
    })
    .catch(() => {})
    .finally(() => {
      hydrated = true
      publish(capableHostIds)
    })
  return hydration
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  void hydrate()
  return () => listeners.delete(listener)
}

/**
 * Records whether a paired host advertised `avatar.v1` on its last readable status. The answer is
 * kept across launches so the Avatar tab stays while that host sleeps or is out of reach.
 */
export function recordAvatarCapability(hostId: string, capable: boolean): void {
  if (capableHostIds.has(hostId) === capable && (hydrated || capable)) {
    return
  }
  if (capable) {
    refusedBeforeHydration.delete(hostId)
  } else if (!hydrated) {
    refusedBeforeHydration.add(hostId)
  }
  const next = new Set(capableHostIds)
  if (capable) {
    next.add(hostId)
  } else {
    next.delete(hostId)
  }
  publish(next)
  void hydrate().then(() =>
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify([...capableHostIds])).catch(() => {})
  )
}

/** The host the avatar tab binds to: the first paired host, in pairing order, that runs an avatar. */
export function selectAvatarHostId(
  pairedHostIds: readonly string[],
  capable: ReadonlySet<string>
): string | null {
  return pairedHostIds.find((hostId) => capable.has(hostId)) ?? null
}

export function useAvatarCapableHostIds(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => capableHostIds)
}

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
  const storeHydrated = useSyncExternalStore(subscribe, () => hydrated)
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
  const connected = clients.filter((entry) => entry.state === 'connected')
  const connectedRef = useRef(connected)
  connectedRef.current = connected
  // the list is rebuilt on every host-state tick; only a change in who is connected re-probes
  const connectedKey = connected.map((entry) => entry.hostId).join(',')
  useEffect(() => {
    const stops = connectedRef.current.map((entry) =>
      startRuntimeCapabilityProbe(entry.client, (capabilities) => {
        recordAvatarCapability(entry.hostId, capabilities.includes(AVATAR_RUNTIME_CAPABILITY))
        recordBotsCapability(entry.hostId, capabilities)
      })
    )
    return () => {
      for (const stop of stops) {
        stop()
      }
    }
  }, [connectedKey])
}
