import { useSyncExternalStore } from 'react'

const pending = new Set<string>()
const listeners = new Set<() => void>()
let version = 0

function changed(): void {
  version += 1
  for (const listener of listeners) {
    listener()
  }
}

/** Marks a chat opened by New brainstorm, by its tab id and later its session id, so its first
 *  send starts the brainstorm. */
export function markBrainstormPending(key: string): void {
  if (!pending.has(key)) {
    pending.add(key)
    changed()
  }
}

export function clearBrainstormPending(key: string): void {
  if (pending.delete(key)) {
    changed()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Whether any of `keys` names a chat still waiting for the idea that starts its brainstorm. */
export function useBrainstormPending(keys: readonly string[]): boolean {
  useSyncExternalStore(subscribe, () => version)
  return keys.some((key) => pending.has(key))
}
