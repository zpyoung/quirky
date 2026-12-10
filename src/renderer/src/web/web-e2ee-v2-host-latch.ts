import {
  createPairedE2EEFramingPolicy,
  type PairedE2EEFramingPolicy,
  type PairedE2EEV2LatchStore
} from '../../../shared/paired-e2ee-framing-policy'
import {
  emptyE2EEV2LatchState,
  failClosedE2EEV2LatchState,
  isE2EEV2HostKey,
  isE2EEV2HostLatched,
  latchE2EEV2Host,
  mergeE2EEV2LatchState,
  releaseE2EEV2Host,
  type E2EEV2LatchState
} from '../../../shared/paired-e2ee-v2-latch-state'

// Hosts (by pinned public key) that took capability-carrying v2 token auth from this browser.
const STORAGE_KEY = 'quirky.web.e2eeV2Hosts.v1'
// A separate key, so pages from older builds keep reading and writing the plain host array.
const FAIL_CLOSED_STORAGE_KEY = 'quirky.web.e2eeV2Hosts.failClosed.v1'

function readLatchState(): E2EEV2LatchState {
  let state: E2EEV2LatchState
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw === null ? [] : JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      throw new Error('not a host list')
    }
    state = { ...emptyE2EEV2LatchState(), hosts: new Set(parsed.filter(isE2EEV2HostKey)) }
  } catch {
    return quarantineUnreadableLatch()
  }
  try {
    const failClosed = window.localStorage.getItem(FAIL_CLOSED_STORAGE_KEY)
    if (failClosed !== null) {
      const parsed: unknown = JSON.parse(failClosed)
      state.failClosed = true
      if (Array.isArray(parsed)) {
        state.released = new Set(parsed.filter(isE2EEV2HostKey))
      }
    }
  } catch {
    state.failClosed = true
  }
  return state
}

// Why fail closed: unreadable storage must not let an on-path party force legacy on a host that spoke v2.
function quarantineUnreadableLatch(): E2EEV2LatchState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw !== null) {
      window.localStorage.setItem(`${STORAGE_KEY}.unreadable`, raw)
    }
    window.localStorage.setItem(STORAGE_KEY, '[]')
    if (window.localStorage.getItem(FAIL_CLOSED_STORAGE_KEY) === null) {
      window.localStorage.setItem(FAIL_CLOSED_STORAGE_KEY, '[]')
    }
  } catch {
    // Storage is unavailable; this page stays fail-closed in memory.
  }
  return failClosedE2EEV2LatchState()
}

function persist(state: E2EEV2LatchState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...state.hosts]))
    if (state.failClosed) {
      window.localStorage.setItem(FAIL_CLOSED_STORAGE_KEY, JSON.stringify([...state.released]))
    }
  } catch {
    // The in-memory latch still applies for this page.
  }
}

let latched: E2EEV2LatchState | null = null

// Why re-read: another tab may have latched the host since.
function load(): E2EEV2LatchState {
  const current = latched ?? emptyE2EEV2LatchState()
  mergeE2EEV2LatchState(current, readLatchState())
  latched = current
  return current
}

const webLatchStore: PairedE2EEV2LatchStore = {
  hydrate: async () => {
    load()
  },
  isLatched: (hostPublicKeyB64) => isE2EEV2HostLatched(latched ?? load(), hostPublicKeyB64),
  latch: (hostPublicKeyB64) => {
    if (latchE2EEV2Host(latched ?? load(), hostPublicKeyB64)) {
      persist(load())
    }
  }
}

const policies = new Map<string, PairedE2EEFramingPolicy>()

/** One policy per host for the page, so every socket shares what a refused v2 dial taught. */
export function webE2EEFramingPolicy(hostPublicKeyB64: string): PairedE2EEFramingPolicy {
  let policy = policies.get(hostPublicKeyB64)
  if (!policy) {
    policy = createPairedE2EEFramingPolicy(hostPublicKeyB64, webLatchStore)
    policies.set(hostPublicKeyB64, policy)
  }
  return policy
}

export function isWebHostLatchedToE2EEV2(hostPublicKeyB64: string): boolean {
  return webLatchStore.isLatched(hostPublicKeyB64) === true
}

/** A host's own sealed reply asked for v2 (it latched this device): every later socket uses v2. */
export function latchWebHostToE2EEV2(hostPublicKeyB64: string): void {
  webLatchStore.latch(hostPublicKeyB64)
}

/** Only after the host itself, over a channel keyed to its pinned key, shows it predates v2 token auth. */
export function unlatchWebHostFromE2EEV2(hostPublicKeyB64: string): void {
  const current = load()
  if (releaseE2EEV2Host(current, hostPublicKeyB64)) {
    persist(current)
  }
}

export function resetWebE2EEV2HostLatchForTests(): void {
  latched = null
  policies.clear()
}
