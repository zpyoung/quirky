// A send the host never answered, kept across reloads until a read of the host's journal says
// whether it landed. Each chat has at most one; the sender writes it when it hands the text back.

import { z } from 'zod'
import { translate } from '@/i18n/i18n'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session-journal-types'
import {
  clearNativeChatComposerDraftIfUnchanged,
  readNativeChatComposerDraft,
  structuredAgentSessionDraftScopeKey
} from './native-chat-composer-draft-store'
import {
  holdStructuredAgentSessionSends,
  setStructuredAgentSessionSendNotice
} from './structured-agent-session-pending-sends'

export type UnconfirmedSend = {
  sessionId: string
  clientMessageId: string
  text: string
  at: string
}

const STORAGE_KEY = 'quirky.chat.unconfirmedSends.v1'
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

const StoredUnconfirmedSends = z.array(
  z.object({
    sessionId: z.string(),
    clientMessageId: z.string(),
    text: z.string(),
    at: z.string()
  })
)

const listeners = new Set<() => void>()
const holds = new Map<string, () => void>()
// Where records live when storage is unavailable or refuses a write.
let fallback: UnconfirmedSend[] = []

function readStored(): UnconfirmedSend[] {
  let raw: string | null
  try {
    raw = localStorage.getItem(STORAGE_KEY)
  } catch {
    return fallback
  }
  if (raw === null) {
    return []
  }
  try {
    const parsed = StoredUnconfirmedSends.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : []
  } catch {
    return []
  }
}

function writeStored(sends: readonly UnconfirmedSend[]): void {
  fallback = [...sends]
  try {
    if (sends.length === 0) {
      localStorage.removeItem(STORAGE_KEY)
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(sends))
    }
  } catch {
    // kept in memory by the fallback above
  }
}

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function isFresh(send: UnconfirmedSend, now: number): boolean {
  const age = now - Date.parse(send.at)
  return Number.isFinite(age) && age < MAX_AGE_MS
}

function readFresh(): UnconfirmedSend[] {
  const stored = readStored()
  const now = Date.now()
  const fresh = stored.filter((send) => isFresh(send, now))
  if (fresh.length !== stored.length) {
    writeStored(fresh)
    for (const send of stored) {
      if (!fresh.includes(send)) {
        releaseUnconfirmedSendHold(send.sessionId)
      }
    }
    notify()
  }
  return fresh
}

/** The text a message carries, as the composer would show it. */
export function structuredAgentSessionBodyText(body: AgentJournalMessageItem): string {
  return body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

/** Keeps the send durable, replacing any earlier record of the chat. */
export function recordUnconfirmedSend(send: UnconfirmedSend): void {
  writeStored([...readFresh().filter((kept) => kept.sessionId !== send.sessionId), send])
  notify()
}

export function unconfirmedSendFor(sessionId: string): UnconfirmedSend | null {
  return readFresh().find((send) => send.sessionId === sessionId) ?? null
}

/**
 * Ends the record once a read of the host's journal has decided it. `accepted` also clears the
 * composer draft when it is still the message that was handed back; both say so once on the chat's
 * line. Nothing happens for a chat with no record, so a second read never repeats the notice.
 */
export function settleUnconfirmedSend(sessionId: string, outcome: 'accepted' | 'absent'): void {
  const send = unconfirmedSendFor(sessionId)
  if (!send) {
    return
  }
  writeStored(readStored().filter((kept) => kept.sessionId !== sessionId))
  releaseUnconfirmedSendHold(sessionId)
  if (outcome === 'accepted') {
    clearHandedBackDraft(send)
  }
  setStructuredAgentSessionSendNotice(
    sessionId,
    outcome === 'accepted'
      ? translate('components.chatPlugin.send.accepted', 'Your last message reached the agent.')
      : translate(
          'components.chatPlugin.send.absent',
          'The agent didn’t receive your last message. Send it again when you’re ready.'
        )
  )
  notify()
}

function clearHandedBackDraft(send: UnconfirmedSend): void {
  const scopeKey = structuredAgentSessionDraftScopeKey(send.sessionId)
  const draft = readNativeChatComposerDraft(scopeKey)
  const handedBackImages = `returned-${send.clientMessageId}-`
  if (
    send.text !== '' &&
    draft.text === send.text &&
    draft.images.every((image) => image.id.startsWith(handedBackImages))
  ) {
    clearNativeChatComposerDraftIfUnchanged(scopeKey, draft)
  }
}

export function subscribeUnconfirmedSends(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Keeps the chat's sends out, saying why, until its record settles. */
export function holdSendsWhileUnconfirmed(sessionId: string): void {
  if (holds.has(sessionId) || !unconfirmedSendFor(sessionId)) {
    return
  }
  holds.set(sessionId, holdStructuredAgentSessionSends(sessionId))
  setStructuredAgentSessionSendNotice(
    sessionId,
    translate(
      'components.chatPlugin.send.checking',
      'Checking whether your last message reached the agent…'
    )
  )
}

export function releaseUnconfirmedSendHold(sessionId: string): void {
  holds.get(sessionId)?.()
  holds.delete(sessionId)
}

export function resetUnconfirmedSendsForTests(): void {
  for (const sessionId of holds.keys()) {
    releaseUnconfirmedSendHold(sessionId)
  }
  writeStored([])
  listeners.clear()
}
