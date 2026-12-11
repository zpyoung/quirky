import AsyncStorage from '@react-native-async-storage/async-storage'
import { isE2EEV2HostKey } from '../../../src/shared/paired-e2ee-v2-latch-state'

// Why: once a host has completed a v2 handshake on any path, a later legacy
// handshake to it can only be a downgrade, so the phone refuses to fall back.
// Keyed by the pinned host public key, which is not a secret.
// No host cap: evicting a latch would let that host fall back to legacy.
const STORAGE_KEY = 'quirky:e2ee-v2-hosts'
const RECOVERY_KEY = `${STORAGE_KEY}:fail-closed`

type InventoryState = 'loading' | 'read-error' | 'quarantined' | 'ready'

const latched = new Set<string>()
let inventory: InventoryState = 'loading'
let hasUnwrittenLatch = false
let hydration: Promise<void> | null = null
let writeChain: Promise<void> = Promise.resolve()

export function hydrateE2EEV2HostLatch(): Promise<void> {
  hydration ??= readInventory().catch(() => {
    inventory = 'read-error'
    hydration = null
  })
  return hydration
}

async function readInventory(): Promise<void> {
  // Why: native getItem can report a stored empty string as null.
  const [stored, recovery] = await AsyncStorage.multiGet([STORAGE_KEY, RECOVERY_KEY])
  if (stored?.[0] !== STORAGE_KEY || recovery?.[0] !== RECOVERY_KEY) {
    inventory = 'quarantined'
    return
  }
  const hosts = parseHostKeys(stored[1])
  for (const key of hosts.keys) {
    latched.add(key)
  }
  // A previous recovery marker means the full inventory was lost. Its release
  // list cannot establish which pins had previously required v2.
  if (hosts.unreadable || recovery[1] !== null) {
    inventory = 'quarantined'
    return
  }
  inventory = 'ready'
  if (hasUnwrittenLatch) {
    persist()
  }
}

export function getHostE2EEV2Requirement(
  hostPublicKeyB64: string
): Exclude<InventoryState, 'ready'> | 'v2-required' | 'not-latched' {
  if (latched.has(hostPublicKeyB64)) {
    return 'v2-required'
  }
  return inventory === 'ready' ? 'not-latched' : inventory
}

export function latchHostToE2EEV2(hostPublicKeyB64: string): void {
  if (!hostPublicKeyB64 || latched.has(hostPublicKeyB64)) {
    return
  }
  latched.add(hostPublicKeyB64)
  hasUnwrittenLatch = true
  if (inventory === 'ready') {
    persist()
  } else if (inventory !== 'quarantined') {
    void hydrateE2EEV2HostLatch()
  }
}

export function resetE2EEV2HostLatchForTests(): void {
  latched.clear()
  inventory = 'loading'
  hasUnwrittenLatch = false
  hydration = null
  writeChain = Promise.resolve()
}

function persist(): void {
  hasUnwrittenLatch = false
  const snapshot = JSON.stringify([...latched])
  writeChain = writeChain
    .then(() => AsyncStorage.setItem(STORAGE_KEY, snapshot))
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
