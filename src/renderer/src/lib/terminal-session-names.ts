import { useSyncExternalStore } from 'react'

/**
 * A terminal tab's name for the agent session it runs, remembered on this client so Session History
 * still shows it after the tab closes and a resume can name the new tab with it.
 */
const STORAGE_KEY = 'quirky.terminalSessionNames.v1'
const MAX_SAVED_NAMES = 500

type SavedSessionName = { name: string; usedAt: number }

let cache: Map<string, SavedSessionName> | null = null
const listeners = new Set<() => void>()

export function terminalSessionNameKey(
  executionHostId: string,
  agent: string,
  sessionId: string
): string {
  return `${executionHostId}\0${agent}\0${sessionId}`
}

function load(): Map<string, SavedSessionName> {
  if (cache) {
    return cache
  }
  cache = new Map()
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    if (Array.isArray(saved)) {
      for (const entry of saved) {
        if (
          Array.isArray(entry) &&
          typeof entry[0] === 'string' &&
          typeof entry[1]?.name === 'string' &&
          typeof entry[1]?.usedAt === 'number'
        ) {
          cache.set(entry[0], { name: entry[1].name, usedAt: entry[1].usedAt })
        }
      }
    }
  } catch {
    // unreadable storage starts empty; the next save rewrites it
  }
  return cache
}

function persist(names: Map<string, SavedSessionName>): void {
  while (names.size > MAX_SAVED_NAMES) {
    let oldest: string | null = null
    for (const [key, value] of names) {
      if (oldest === null || value.usedAt < (names.get(oldest)?.usedAt ?? Infinity)) {
        oldest = key
      }
    }
    if (oldest === null) {
      break
    }
    names.delete(oldest)
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...names]))
  } catch {
    // a refused write keeps the in-memory name for this run
  }
  for (const listener of listeners) {
    listener()
  }
}

export function readTerminalSessionName(key: string): string | undefined {
  return load().get(key)?.name
}

export function saveTerminalSessionName(key: string, name: string, now = Date.now()): void {
  const trimmed = name.trim()
  if (!trimmed) {
    return
  }
  const names = load()
  if (names.get(key)?.name === trimmed) {
    return
  }
  names.set(key, { name: trimmed, usedAt: now })
  persist(names)
}

/** Forgets the session's name only while it is still the one the clearing tab showed. */
export function forgetTerminalSessionName(key: string, expectedName: string): void {
  const names = load()
  if (names.get(key)?.name !== expectedName) {
    return
  }
  names.delete(key)
  persist(names)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useTerminalSessionName(key: string): string | undefined {
  return useSyncExternalStore(subscribe, () => readTerminalSessionName(key))
}

export function resetTerminalSessionNamesForTest(): void {
  cache = null
}
