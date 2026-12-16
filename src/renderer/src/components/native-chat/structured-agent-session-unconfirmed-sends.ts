// A send the host never answered, kept across reloads until a read of the host's journal says
// whether it landed. Each chat has at most one; the sender writes it when it hands the text back.

import { z } from 'zod'
import { translate } from '@/i18n/i18n'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session-journal-types'
import { agentSessionUnconfirmedSendParts } from '../../../../shared/agent-session-refusal-notice'
import { agentSessionWriteNoticeText } from './agent-session-write-notice-text'
import {
  clearNativeChatComposerDraftIfUnchanged,
  readNativeChatComposerDraft,
  structuredAgentSessionDraftScopeKey
} from './native-chat-composer-draft-store'
import {
  getStructuredAgentSessionSendNotice,
  setStructuredAgentSessionSendNotice
} from './structured-agent-session-pending-sends'

export type UnconfirmedSend = {
  sessionId: string
  clientMessageId: string
  text: string
  /** What the host fingerprints for the id; absent on a record that predates it. */
  bodyFingerprint?: string
  at: string
}

const STORAGE_KEY = 'quirky.chat.unconfirmedSends.v1'
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
export const UNCONFIRMED_RESEND_WAIT_MS = 30_000

const StoredUnconfirmedSends = z.array(
  z.object({
    sessionId: z.string(),
    clientMessageId: z.string(),
    text: z.string(),
    bodyFingerprint: z.string().optional(),
    at: z.string()
  })
)

const listeners = new Set<() => void>()
type ResendWait = {
  clientMessageId: string
  elapsed: boolean
  timer: ReturnType<typeof setTimeout>
}
const resendWaits = new Map<string, ResendWait>()
// Where records live when storage is unavailable or refuses a write.
let fallback: UnconfirmedSend[] = []
// A refused write leaves storage behind memory, so memory is read until a write lands again.
let storageBehind = false

function readStored(): UnconfirmedSend[] {
  if (storageBehind) {
    return fallback
  }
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
    storageBehind = false
  } catch {
    storageBehind = true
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
        endResendWait(send.sessionId)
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

/** The send fields beside the message that the host also compares under a send's id. */
export type UnconfirmedSendControl = {
  delivery?: 'queue-if-active'
  queuedAgent?: string
  options?: Readonly<Record<string, string>>
  usageLimitContinuationOfTurnItemId?: string
}

/** What the host compares under a send's id: the whole message and the control fields, not only its text. */
export function structuredAgentSessionBodyFingerprint(
  body: AgentJournalMessageItem,
  control: UnconfirmedSendControl = {}
): string {
  const fields = {
    ...(control.delivery ? { delivery: control.delivery } : {}),
    ...(control.queuedAgent ? { queuedAgent: control.queuedAgent } : {}),
    ...(control.options ? { options: control.options } : {}),
    ...(control.usageLimitContinuationOfTurnItemId
      ? { usageLimitContinuationOfTurnItemId: control.usageLimitContinuationOfTurnItemId }
      : {})
  }
  // A send with no control fields keeps the body-only form, so records written before these
  // fields were fingerprinted still match their identical resend.
  return Object.keys(fields).length === 0
    ? JSON.stringify(body)
    : JSON.stringify({ body, ...fields })
}

/** Whether a send of this body is the very message the record holds, so its id may be reused. */
export function isUnconfirmedSendOf(
  send: UnconfirmedSend,
  body: AgentJournalMessageItem,
  control: UnconfirmedSendControl = {}
): boolean {
  return send.bodyFingerprint === undefined
    ? send.text === structuredAgentSessionBodyText(body)
    : send.bodyFingerprint === structuredAgentSessionBodyFingerprint(body, control)
}

/** Keeps the send durable, replacing any earlier record of the chat. */
export function recordUnconfirmedSend(send: UnconfirmedSend): void {
  writeStored([...readFresh().filter((kept) => kept.sessionId !== send.sessionId), send])
  endResendWait(send.sessionId)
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
  endResendWait(sessionId)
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

/**
 * Whether a resend of the recorded message waits for its record to settle. It waits at most
 * `UNCONFIRMED_RESEND_WAIT_MS` after the first resend asked, saying so on the chat's line; a
 * different message never waits, so a send whose fate is unknown does not freeze the chat.
 */
export function holdResendOfUnconfirmedSend(send: UnconfirmedSend): boolean {
  const kept = resendWaits.get(send.sessionId)
  if (kept && kept.clientMessageId === send.clientMessageId) {
    if (!kept.elapsed) {
      noteCheckingUnconfirmedSend(send.sessionId)
    }
    return !kept.elapsed
  }
  endResendWait(send.sessionId)
  const wait: ResendWait = {
    clientMessageId: send.clientMessageId,
    elapsed: false,
    timer: setTimeout(() => {
      wait.elapsed = true
      if (getStructuredAgentSessionSendNotice(send.sessionId) === checkingNotice()) {
        setStructuredAgentSessionSendNotice(
          send.sessionId,
          agentSessionWriteNoticeText(agentSessionUnconfirmedSendParts(undefined))
        )
      }
    }, UNCONFIRMED_RESEND_WAIT_MS)
  }
  resendWaits.set(send.sessionId, wait)
  noteCheckingUnconfirmedSend(send.sessionId)
  return true
}

function checkingNotice(): string {
  return translate(
    'components.chatPlugin.send.checking',
    'Checking whether your last message reached the agent…'
  )
}

function noteCheckingUnconfirmedSend(sessionId: string): void {
  setStructuredAgentSessionSendNotice(sessionId, checkingNotice())
}

function endResendWait(sessionId: string): void {
  const wait = resendWaits.get(sessionId)
  if (wait) {
    clearTimeout(wait.timer)
    resendWaits.delete(sessionId)
  }
}

export function resetUnconfirmedSendsForTests(): void {
  for (const sessionId of resendWaits.keys()) {
    endResendWait(sessionId)
  }
  writeStored([])
  storageBehind = false
  fallback = []
  listeners.clear()
}
