import { useSyncExternalStore } from 'react'
import { isWebClientLocation } from '@/lib/web-client-location'
import { restoreLocalStructuredSessionTabsOnce } from './local-structured-session-tabs-sync/inventory-refresh'

// Whether THIS machine's runtime holds a structured chat (a saved record, or one a client created
// here), as main derives it from the host's records. Building the host alone is not holding one:
// session history and phone launches build it too. Chat is always a launchable row, so the machine
// mirrors its chats whether or not it holds any. The browser client has no runtime of its own.

let held = false
let pushes = 0
const listeners = new Set<() => void>()
let stopListening: (() => void) | null = null

function setHeld(next: boolean): void {
  if (held === next) {
    return
  }
  held = next
  for (const listener of listeners) {
    listener()
  }
}

function onHeldChanged(next: boolean): void {
  pushes += 1
  setHeld(next)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // Why optional: a window without the desktop bridge has no runtime to hold chats.
  const app = typeof window === 'undefined' ? undefined : window.api?.app
  if (!stopListening && app && !isWebClientLocation()) {
    stopListening = app.onStructuredAgentSessionsHeldChanged(onHeldChanged)
    void readLocalStructuredAgentSessionsHeld()
  }
  return () => {
    listeners.delete(listener)
  }
}

/** Asks this machine's runtime whether it holds a structured chat. */
export async function readLocalStructuredAgentSessionsHeld(): Promise<boolean> {
  if (isWebClientLocation()) {
    return false
  }
  const pushesBefore = pushes
  try {
    const answer = (await window.api?.app?.holdsStructuredAgentSessions()) === true
    // A change pushed while the query was in flight is newer than its answer.
    if (pushes === pushesBefore) {
      setHeld(answer)
    }
  } catch {
    // An unanswered query is not an answer; the change event still arrives.
  }
  return held
}

/** This machine's runtime holds a structured chat. */
export function useLocalStructuredAgentSessionsHeld(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => held,
    () => false
  )
}

/** Structured chats can exist on this machine: Chat is always launchable, except in the browser. */
export function useLocalStructuredChatsInUse(): boolean {
  return !isWebClientLocation()
}

/** The same answer for one-shot startup work. */
export async function localStructuredChatsInUse(): Promise<boolean> {
  return !isWebClientLocation()
}

/** Startup's restore of this machine's chats; the browser client has none to restore. */
export async function restoreLocalStructuredChatsAtStartup(
  runStep: (restore: () => Promise<void>) => Promise<unknown>
): Promise<void> {
  if (await localStructuredChatsInUse()) {
    await runStep(() => restoreLocalStructuredSessionTabsOnce())
  }
}

/** @internal - tests need a clean module between cases. */
export function resetLocalStructuredChatsForTests(): void {
  stopListening?.()
  stopListening = null
  held = false
  pushes = 0
  listeners.clear()
}
