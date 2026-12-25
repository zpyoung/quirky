import type { ChatReading, FoundChat } from './host-chat-contract'
import type { Spend } from './review-plan'
import { MAX_REPORT_BYTES } from './review-report'

/** An agent is idle before it reads its prompt as well as after its reply. */
const STARTING_MS = 60_000
/** The last charge can arrive a little after the reply. */
const LATE_COST_MS = 60_000
const FENCED = /^```json[ \t]*\r?\n([\s\S]*)\n```$/

const ENDED_BY = {
  cost: 'spend_limit',
  time: 'timed_out',
  'app-closed': 'app_closed'
} as const

export type ChatReview =
  | { state: 'running' }
  | { state: 'incomplete'; reason: string; durationMs: number | null }
  | { state: 'ended'; durationMs: number | null; report: string }

const between = (from: number | null, to: number | null) =>
  from === null || to === null ? null : Math.max(0, to - from)

/** What stops anyone from using what the chat says, however good it looks. */
function spoiledBy(chat: FoundChat): string | null {
  if (chat.refusal) {
    return 'tools_not_limited'
  }
  if (chat.hasOtherMessages) {
    return 'other_messages'
  }
  return chat.limits?.endedBy ? ENDED_BY[chat.limits.endedBy] : null
}

/** The report is the whole reply, bare or in one json fence. */
const reportIn = (text: string) => FENCED.exec(text.trim())?.[1] ?? text.trim()

/** Reads one look at a chat. Whatever isn't a whole reply in time is incomplete, never a pass. */
export function reviewFromChat(
  chat: ChatReading,
  {
    model,
    now,
    repliedAt,
    isLastLook
  }: {
    model: string
    now: number
    /** When its reply was first seen, if the host doesn't say when it finished. */
    repliedAt: number | null
    isLastLook: boolean
  }
): ChatReview {
  if (!chat.found) {
    return { state: 'incomplete', reason: 'session_lost', durationMs: null }
  }
  const { state, startedAt, endedAt, reply, limits, cost } = chat
  const incomplete = (reason: string): ChatReview => ({
    state: 'incomplete',
    reason,
    durationMs: between(startedAt, reply?.finishedAt ?? endedAt)
  })
  const spoiled = spoiledBy(chat)
  if (spoiled) {
    return { state: 'incomplete', reason: spoiled, durationMs: between(startedAt, endedAt) }
  }
  if (state === 'unverifiable') {
    // A restart can cause this for a moment.
    return isLastLook ? incomplete('unverifiable') : { state: 'running' }
  }
  if (state === 'starting' || state === 'working') {
    return { state: 'running' }
  }
  if (state === 'waiting') {
    return incomplete('asked_for_input')
  }
  if (!reply) {
    const isStarting = state === 'idle' && startedAt !== null && now - startedAt < STARTING_MS
    return isStarting ? { state: 'running' } : incomplete('no_report')
  }
  if (chat.model !== model) {
    return incomplete('model_differs')
  }
  if (!reply.isComplete) {
    return incomplete('reply_cut')
  }
  if (Buffer.byteLength(reply.text) > MAX_REPORT_BYTES) {
    return incomplete('reply_too_long')
  }
  const durationMs = between(startedAt, reply.finishedAt)
  if (durationMs === null && !limits?.deadlineAt) {
    // Only a limit that the host kept proves that it was in time.
    return incomplete('time_unknown')
  }
  const mayStillCost =
    !cost.isComplete && now - (reply.finishedAt ?? repliedAt ?? now) < LATE_COST_MS
  return mayStillCost && !isLastLook
    ? { state: 'running' }
    : { state: 'ended', durationMs, report: reportIn(reply.text) }
}

/** Null unless the whole charge is known. Part of one would look like a cheap review. */
export function spendFromChat(chat: ChatReading): Spend {
  if (!chat.found) {
    return null
  }
  const { micros, currency, quality, isComplete } = chat.cost
  const isKnown =
    isComplete &&
    (quality === 'reported' || quality === 'estimated') &&
    currency === 'USD' &&
    micros !== null &&
    Number.isSafeInteger(micros) &&
    micros >= 0
  return isKnown
    ? { currency, micros: String(micros), ...(quality === 'estimated' && { quality }) }
    : null
}
