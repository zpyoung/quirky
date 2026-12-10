/**
 * Which hosts (by pinned public key) must get E2EE v2. After the stored list could not be read,
 * every host counts as latched (failClosed) except those whose own status, sealed to their pinned
 * key, showed they predate v2 token auth (released). Never shrinks except through that release.
 */
export type E2EEV2LatchState = {
  hosts: Set<string>
  failClosed: boolean
  released: Set<string>
}

export function emptyE2EEV2LatchState(): E2EEV2LatchState {
  return { hosts: new Set(), failClosed: false, released: new Set() }
}

export function failClosedE2EEV2LatchState(): E2EEV2LatchState {
  return { hosts: new Set(), failClosed: true, released: new Set() }
}

export function isE2EEV2HostLatched(state: E2EEV2LatchState, hostPublicKeyB64: string): boolean {
  return (
    state.hosts.has(hostPublicKeyB64) || (state.failClosed && !state.released.has(hostPublicKeyB64))
  )
}

/** True when the state changed. */
export function latchE2EEV2Host(state: E2EEV2LatchState, hostPublicKeyB64: string): boolean {
  if (!hostPublicKeyB64 || state.hosts.has(hostPublicKeyB64)) {
    return false
  }
  state.hosts.add(hostPublicKeyB64)
  state.released.delete(hostPublicKeyB64)
  return true
}

/** True when the state changed. */
export function releaseE2EEV2Host(state: E2EEV2LatchState, hostPublicKeyB64: string): boolean {
  const removed = state.hosts.delete(hostPublicKeyB64)
  if (!state.failClosed || state.released.has(hostPublicKeyB64)) {
    return removed
  }
  state.released.add(hostPublicKeyB64)
  return true
}

/** Fold another process's or tab's copy in; latches and the fail-closed mode only ever add up. */
export function mergeE2EEV2LatchState(into: E2EEV2LatchState, from: E2EEV2LatchState): void {
  for (const key of from.hosts) {
    into.hosts.add(key)
  }
  into.failClosed ||= from.failClosed
  for (const key of from.released) {
    if (!into.hosts.has(key)) {
      into.released.add(key)
    }
  }
}

const MAX_HOST_KEY_LENGTH = 128

export function isE2EEV2HostKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_HOST_KEY_LENGTH
}
