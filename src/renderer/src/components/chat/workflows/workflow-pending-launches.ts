import { useSyncExternalStore } from 'react'

const pending = new Map<string, string>()
const listeners = new Set<() => void>()
let version = 0

function changed(): void {
  version += 1
  for (const listener of listeners) {
    listener()
  }
}

/** Marks a chat opened by New workflow, by its tab id and later its session id, so its first
 *  send starts the workflow. */
export function markWorkflowPending(key: string, command: string): void {
  if (!pending.has(key)) {
    pending.set(key, command)
    changed()
  }
}

export function clearWorkflowPending(key: string): void {
  if (pending.delete(key)) {
    changed()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Whether any of `keys` names a chat still waiting for the idea that starts its workflow. */
export function useWorkflowPending(keys: readonly string[]): string | undefined {
  useSyncExternalStore(subscribe, () => version)
  return keys.map((key) => pending.get(key)).find(Boolean)
}
