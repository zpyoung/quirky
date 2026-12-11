import { renameSync } from 'node:fs'
import { join } from 'node:path'
import { readNodeFileSyncWithinLimit } from './node-bounded-file-reader'
import { writeSecureJsonFile } from './secure-file'
import type { PairedE2EEV2LatchStore } from './paired-e2ee-framing-policy'
import {
  emptyE2EEV2LatchState,
  failClosedE2EEV2LatchState,
  isE2EEV2HostKey,
  isE2EEV2HostLatched,
  latchE2EEV2Host,
  mergeE2EEV2LatchState,
  releaseE2EEV2Host,
  type E2EEV2LatchState
} from './paired-e2ee-v2-latch-state'

export type NodeE2EEV2HostLatchStore = PairedE2EEV2LatchStore & {
  /** Only after the host itself, over a channel keyed to its pinned key, shows it predates v2 token auth. */
  unlatch: (hostPublicKeyB64: string) => void
}

export const REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME = 'remote-runtime-e2ee-v2-hosts.json'
// Why no host cap: evicting a latch would let that host fall back to legacy. A file past this
// limit is unreadable, which fails closed like any other unreadable list.
const MAX_FILE_BYTES = 1024 * 1024

let configured: { userDataPath: string | null; store: NodeE2EEV2HostLatchStore } | null = null

/** Persist v2-capable hosts in this profile; the desktop app and the CLI share it. */
export function configureRemoteRuntimeE2EEV2HostLatch(userDataPath: string | null): void {
  if (configured?.userDataPath === userDataPath) {
    return
  }
  configured = {
    userDataPath,
    store: createNodeE2EEV2HostLatchStore(
      userDataPath ? join(userDataPath, REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME) : null
    )
  }
}

/** Unconfigured processes (tests, tools) keep the latch in memory. */
export function remoteRuntimeE2EEV2HostLatchStore(): NodeE2EEV2HostLatchStore {
  configured ??= { userDataPath: null, store: createNodeE2EEV2HostLatchStore(null) }
  return configured.store
}

/**
 * Hosts (by pinned public key) this profile has authenticated with E2EE v2. Shared by the desktop
 * app and the CLI through the profile directory; a null path keeps the latch in memory only.
 */
export function createNodeE2EEV2HostLatchStore(filePath: string | null): NodeE2EEV2HostLatchStore {
  const recoveryPath = filePath ? `${filePath}.fail-closed` : null
  let state: E2EEV2LatchState | null = null
  const load = (): E2EEV2LatchState => {
    const current = state ?? emptyE2EEV2LatchState()
    const onDisk = readLatchState(filePath, recoveryPath)
    mergeE2EEV2LatchState(current, onDisk)
    if (recoveryPath) {
      const recovery = readLatchState(recoveryPath)
      mergeE2EEV2LatchState(current, recovery)
      if (onDisk.failClosed && !recovery.failClosed) {
        persist(recoveryPath, current)
      }
    }
    state = current
    return current
  }
  return {
    // Why re-read: the other process (desktop or CLI) may have latched the host since.
    hydrate: async () => {
      load()
    },
    // Why never null: the file read is synchronous, so the answer is always known.
    isLatched: (hostPublicKeyB64) => isE2EEV2HostLatched(state ?? load(), hostPublicKeyB64),
    latch: (hostPublicKeyB64) => {
      if (latchE2EEV2Host(state ?? load(), hostPublicKeyB64)) {
        persist(filePath, load(), recoveryPath)
      }
    },
    unlatch: (hostPublicKeyB64) => {
      const current = load()
      if (releaseE2EEV2Host(current, hostPublicKeyB64)) {
        persist(filePath, current, recoveryPath)
      }
    }
  }
}

function persist(
  filePath: string | null,
  state: E2EEV2LatchState,
  recoveryPath: string | null = null
): void {
  if (!filePath) {
    return
  }
  try {
    const data = {
      version: 1,
      hosts: [...state.hosts],
      ...(state.failClosed ? { failClosed: true, released: [...state.released] } : {})
    }
    // Older writers keep using the original path and may discard the recovery fields there.
    if (recoveryPath && state.failClosed) {
      writeSecureJsonFile(recoveryPath, data)
    }
    writeSecureJsonFile(filePath, data)
  } catch (error) {
    // The in-memory latch still applies for this process.
    console.warn('[remote-runtime] Could not save the E2EE v2 host list:', error)
  }
}

function readLatchState(
  filePath: string | null,
  recoveryPath: string | null = null
): E2EEV2LatchState {
  if (!filePath) {
    return emptyE2EEV2LatchState()
  }
  try {
    const parsed: unknown = JSON.parse(
      readNodeFileSyncWithinLimit(filePath, MAX_FILE_BYTES, {
        regularFileOnly: true
      }).buffer.toString('utf8')
    )
    if (typeof parsed !== 'object' || parsed === null || !('hosts' in parsed)) {
      throw new Error('not a host list')
    }
    const { hosts } = parsed
    if (!Array.isArray(hosts)) {
      throw new Error('not a host list')
    }
    const released = 'released' in parsed && Array.isArray(parsed.released) ? parsed.released : []
    return {
      hosts: new Set(hosts.filter(isE2EEV2HostKey)),
      failClosed: 'failClosed' in parsed && parsed.failClosed === true,
      released: new Set(released.filter(isE2EEV2HostKey))
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return emptyE2EEV2LatchState()
    }
    return quarantineUnreadableLatchFile(filePath, recoveryPath, error)
  }
}

// Why fail closed: a lost list must not let an on-path party force legacy on a host that spoke v2.
function quarantineUnreadableLatchFile(
  filePath: string,
  recoveryPath: string | null,
  error: unknown
): E2EEV2LatchState {
  const state = failClosedE2EEV2LatchState()
  console.warn(
    '[remote-runtime] The E2EE v2 host list is unreadable; every host now needs E2EE v2 until it shows it predates it:',
    error
  )
  if (!recoveryPath) {
    return state
  }
  try {
    // Keep durable fail-closed evidence before moving the unreadable list out of the way.
    writeSecureJsonFile(recoveryPath, { version: 1, hosts: [], failClosed: true, released: [] })
    renameSync(filePath, `${filePath}.unreadable-${Date.now()}`)
  } catch {
    // Still unreadable on the next read, which fails closed again.
    return state
  }
  persist(filePath, state)
  return state
}
