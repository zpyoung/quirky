import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { NEEDS_YOU_CAPABILITY } from '../../../src/shared/needs-you/needs-you-types'
import { startRuntimeCapabilityProbe } from '../transport/runtime-capability-probe'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'

const STORAGE_KEY = 'quirky.needsYou.capableHostIds'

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
 * Records whether a paired host advertised `needs-you.v1` on its last readable status. The answer
 * is kept across launches so the Needs you tab stays while that host sleeps or is out of reach.
 */
export function recordNeedsYouCapability(hostId: string, capable: boolean): void {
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

/** The first paired host, in pairing order, that keeps a Needs you ledger; null when none does. */
export function selectNeedsYouHostId(
  pairedHostIds: readonly string[],
  capable: ReadonlySet<string>
): string | null {
  return pairedHostIds.find((hostId) => capable.has(hostId)) ?? null
}

export function useNeedsYouCapableHostIds(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => capableHostIds)
}

/** A paired host that advertises `needs-you.v1`, or null when none does. */
export function useNeedsYouHostId(pairedHostIds: readonly string[]): string | null {
  return selectNeedsYouHostId(pairedHostIds, useNeedsYouCapableHostIds())
}

/** Probes each connected host's capabilities and records which ones keep a Needs you ledger. */
export function useNeedsYouCapabilityProbe(
  clients: readonly { hostId: string; client: RpcClient; state: ConnectionState }[]
): void {
  const connected = clients.filter((entry) => entry.state === 'connected')
  const connectedRef = useRef(connected)
  connectedRef.current = connected
  // the list is rebuilt on every host-state tick; only a change in who is connected re-probes
  const connectedKey = connected.map((entry) => entry.hostId).join(',')
  useEffect(() => {
    const stops = connectedRef.current.map((entry) =>
      startRuntimeCapabilityProbe(entry.client, (capabilities) =>
        recordNeedsYouCapability(entry.hostId, capabilities.includes(NEEDS_YOU_CAPABILITY))
      )
    )
    return () => {
      for (const stop of stops) {
        stop()
      }
    }
  }, [connectedKey])
}
