import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { startRuntimeCapabilityProbe } from './runtime-capability-probe'
import type { RpcClient } from './rpc-client'
import type { ConnectionState } from './types'

/** The first paired host, in pairing order, that is in `capable`; null when none is. */
export function selectCapableHostId(
  pairedHostIds: readonly string[],
  capable: ReadonlySet<string>
): string | null {
  return pairedHostIds.find((hostId) => capable.has(hostId)) ?? null
}

/**
 * The paired hosts that advertised one capability on their last readable status. The answer is kept
 * across launches, so it stands while a host sleeps or is out of reach.
 */
export function createPersistedCapableHosts(storageKey: string) {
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
    hydration ??= AsyncStorage.getItem(storageKey)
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

  function record(hostId: string, capable: boolean): void {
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
      AsyncStorage.setItem(storageKey, JSON.stringify([...capableHostIds])).catch(() => {})
    )
  }

  return {
    record,
    useCapableHostIds: (): ReadonlySet<string> =>
      useSyncExternalStore(subscribe, () => capableHostIds),
    /** False until the stored answer has loaded. */
    useHydrated: (): boolean => useSyncExternalStore(subscribe, () => hydrated)
  }
}

/** Probes each connected host's capabilities and hands every readable answer to `onCapabilities`. */
export function useConnectedHostCapabilityProbe(
  clients: readonly { hostId: string; client: RpcClient; state: ConnectionState }[],
  onCapabilities: (hostId: string, capabilities: readonly string[]) => void
): void {
  const connected = clients.filter((entry) => entry.state === 'connected')
  const connectedRef = useRef(connected)
  connectedRef.current = connected
  // the list is rebuilt on every host-state tick; only a change in who is connected re-probes
  const connectedKey = connected.map((entry) => entry.hostId).join(',')
  useEffect(() => {
    const stops = connectedRef.current.map((entry) =>
      startRuntimeCapabilityProbe(entry.client, (capabilities) =>
        onCapabilities(entry.hostId, capabilities)
      )
    )
    return () => {
      for (const stop of stops) {
        stop()
      }
    }
  }, [connectedKey])
}
