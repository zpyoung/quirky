import { useSyncExternalStore } from 'react'
import type { ChatViewChoice } from '../../../shared/plugins/plugin-approval'

// Each chat's View menu choice, kept on this desktop only, so no host or paired device can set it.
const STORAGE_KEY = 'quirky.chat.pluginViewChoice.v1'
const MAX_SESSIONS = 500

let choices: Map<string, ChatViewChoice> | null = null
const listeners = new Set<() => void>()

export function isChatViewChoice(value: unknown): value is ChatViewChoice {
  return typeof value === 'string' && (value === 'builtin' || value.includes('/'))
}

function stored(): Map<string, ChatViewChoice> {
  if (choices) {
    return choices
  }
  choices = new Map()
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    for (const entry of Array.isArray(parsed) ? parsed : []) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && isChatViewChoice(entry[1])) {
        choices.set(entry[0], entry[1])
      }
    }
  } catch {
    // unreadable storage reads as no choices
  }
  return choices
}

export function readPluginChatViewChoice(sessionId: string): ChatViewChoice | undefined {
  return stored().get(sessionId)
}

/** Remembers the view chosen for one chat, dropping the oldest choices past the cap. */
export function setPluginChatViewChoice(sessionId: string, choice: ChatViewChoice): void {
  const next = stored()
  next.delete(sessionId)
  next.set(sessionId, choice)
  for (const oldest of [...next.keys()].slice(0, Math.max(0, next.size - MAX_SESSIONS))) {
    next.delete(oldest)
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...next]))
  } catch {
    // the choice still holds until the window reloads
  }
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function usePluginChatViewChoice(sessionId: string): ChatViewChoice | undefined {
  const read = (): ChatViewChoice | undefined => readPluginChatViewChoice(sessionId)
  return useSyncExternalStore(subscribe, read, read)
}
