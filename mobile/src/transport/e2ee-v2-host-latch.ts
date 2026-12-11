import AsyncStorage from '@react-native-async-storage/async-storage'
import { isE2EEV2HostKey } from '../../../src/shared/paired-e2ee-v2-latch-state'

// Why: once a host has completed a v2 handshake on any path, a later legacy
// handshake to it can only be a downgrade, so the phone refuses to fall back.
// Keyed by the pinned host public key, which is not a secret.
// No host cap: evicting a latch would let that host fall back to legacy.
const STORAGE_KEY = 'quirky:e2ee-v2-hosts'
const RECOVERY_KEY = `${STORAGE_KEY}:fail-closed`

let latched: Set<string> | null = null
const pendingLatches = new Set<string>()
const releasedHosts = new Set<string>()
let failClosed = false
let hydration: Promise<void> | null = null
let writeChain: Promise<void> = Promise.resolve()

export function hydrateE2EEV2HostLatch(): Promise<void> {
  hydration ??= (async () => {
    let stored: string | null
    let recovery: string | null
    try {
      stored = await AsyncStorage.getItem(STORAGE_KEY)
      recovery = await AsyncStorage.getItem(RECOVERY_KEY)
    } catch {
      // Why: unreadable is not "nothing latched" — stay unknown (no fallback) and retry later.
      hydration = null
      return
    }
    const hosts = parseHostKeys(stored)
    latched = new Set(hosts.keys)
    failClosed = hosts.unreadable || recovery !== null
    if (!hosts.unreadable) {
      const restored = parseHostKeys(recovery)
      if (!restored.unreadable) {
        for (const key of restored.keys) {
          releasedHosts.add(key)
        }
      }
    }
    const changed = hosts.unreadable || pendingLatches.size > 0
    for (const key of pendingLatches) {
      latched.add(key)
      releasedHosts.delete(key)
    }
    pendingLatches.clear()
    if (changed) {
      persist()
    }
  })()
  return hydration
}

// null = not hydrated yet; callers must then treat the host as latched.
export function isHostLatchedToE2EEV2(hostPublicKeyB64: string): boolean | null {
  if (pendingLatches.has(hostPublicKeyB64)) {
    return true
  }
  return latched
    ? latched.has(hostPublicKeyB64) || (failClosed && !releasedHosts.has(hostPublicKeyB64))
    : null
}

export function latchHostToE2EEV2(hostPublicKeyB64: string): void {
  if (!hostPublicKeyB64) {
    return
  }
  if (!latched) {
    pendingLatches.add(hostPublicKeyB64)
    void hydrateE2EEV2HostLatch()
    return
  }
  if (latched.has(hostPublicKeyB64)) {
    return
  }
  latched.add(hostPublicKeyB64)
  releasedHosts.delete(hostPublicKeyB64)
  persist()
}

/** Only an unreadable inventory can qualify an unknown host for a status-only legacy check. */
export function needsLegacyE2EEStatusCheck(hostPublicKeyB64: string): boolean {
  return (
    failClosed &&
    latched !== null &&
    !latched.has(hostPublicKeyB64) &&
    !releasedHosts.has(hostPublicKeyB64)
  )
}

export function releaseHostAfterLegacyE2EEStatus(hostPublicKeyB64: string): void {
  if (needsLegacyE2EEStatusCheck(hostPublicKeyB64)) {
    releasedHosts.add(hostPublicKeyB64)
    persist()
  }
}

export function resetE2EEV2HostLatchForTests(): void {
  latched = null
  pendingLatches.clear()
  releasedHosts.clear()
  failClosed = false
  hydration = null
  writeChain = Promise.resolve()
}

function persist(): void {
  const snapshot = JSON.stringify([...(latched ?? [])])
  const recovery = failClosed ? JSON.stringify([...releasedHosts]) : null
  writeChain = writeChain
    .then(async () => {
      if (recovery !== null) {
        await AsyncStorage.setItem(RECOVERY_KEY, recovery)
      }
      await AsyncStorage.setItem(STORAGE_KEY, snapshot)
    })
    .catch(() => {
      // The in-memory latch still applies for this app session.
    })
}

function parseHostKeys(raw: string | null): { keys: string[]; unreadable: boolean } {
  if (raw === null) {
    return { keys: [], unreadable: false }
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      const keys = parsed.filter(isE2EEV2HostKey)
      return { keys, unreadable: keys.length !== parsed.length }
    }
  } catch {
    return { keys: [], unreadable: true }
  }
  return { keys: [], unreadable: true }
}
