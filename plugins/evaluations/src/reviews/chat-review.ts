import type { SessionChatsContext } from '@quirky/plugin-sdk'
import { isCompleteQuality } from '@quirky/plugin-sdk/budget-reservations'
import type { Spend } from './review-plan'
import { MAX_REPORT_BYTES } from './review-report'

/** An agent is idle before it reads its prompt as well as after its reply. */
const STARTING_MS = 60_000
/** The last charge can arrive a little after the reply. */
const LATE_COST_MS = 60_000
type ChatReading = Awaited<ReturnType<SessionChatsContext['readChat']>>
type FoundChat = Extract<ChatReading, { found: true }>
type ChatReply = Extract<
  Awaited<ReturnType<SessionChatsContext['readReply']>>,
  { found: true }
>['reply']
type ChatTurn = NonNullable<FoundChat['newestTurn']>

const DATED = /^[-@]\d{8}$/
const FENCED = /^```json[ \t]*\r?\n([\s\S]*)\n```$/

const ENDED_BY = {
  cost: 'spend_limit',
  time: 'timed_out',
  'app-closed': 'app_closed'
} as const

export type ChatReview =
  | { state: 'running' }
  | { state: 'incomplete'; reason: string; durationMs: number | null }
  | { state: 'ended'; durationMs: number | null }

/** The start that must have been answered, and the model that must have answered it. */
type Asked = { operationId: string; model: string }

/** The host gives times as ISO text, or null when nobody recorded one. */
export function millisecondsOf(time: string | null): number | null {
  const at = Date.parse(time ?? '')
  return Number.isNaN(at) ? null : at
}

function between(from: string, to: string | null): number | null {
  const [start, end] = [millisecondsOf(from), millisecondsOf(to)]
  return start === null || end === null ? null : Math.max(0, end - start)
}

/** What stops anyone from using what the chat says, however good it looks. */
function spoiledBy(chat: FoundChat): string | null {
  if (chat.refusal) {
    return 'tools_not_limited'
  }
  if (chat.undelivered) {
    return 'prompt_not_delivered'
  }
  if (chat.hasOtherMessages) {
    return 'other_messages'
  }
  return chat.limits?.endedBy ? ENDED_BY[chat.limits.endedBy] : null
}

/** An agent can add a date to the name, and leaves out a suffix such as `[1m]`, which picks a window. */
export function isSameModel(wanted: string, named: string | null): boolean {
  const base = wanted.replace(/\[[^\]]*\]$/, '')
  return (
    named === wanted ||
    named === base ||
    (named !== null && named.startsWith(base) && DATED.test(named.slice(base.length)))
  )
}

/** Why a finished turn is no answer to what was asked, or null. */
function unusableTurn(turn: ChatTurn, { operationId, model }: Asked): string | null {
  if (turn.operationId !== operationId) {
    return 'other_messages'
  }
  if (turn.outcome === 'unknown') {
    return 'unverifiable'
  }
  if (turn.outcome !== 'completed') {
    return 'reply_failed'
  }
  return isSameModel(model, turn.model) ? null : 'model_differs'
}

/** The report is the whole reply, bare or in one json fence. Anything else gives a reason. */
export function reportFromReply(
  reply: ChatReply,
  asked: Asked
): { report: string } | { reason: string } {
  if (!reply) {
    return { reason: 'no_report' }
  }
  const reason = unusableTurn(reply, asked)
  if (reason) {
    return { reason }
  }
  if (!reply.isComplete) {
    return { reason: 'reply_cut' }
  }
  if (Buffer.byteLength(reply.text) > MAX_REPORT_BYTES) {
    return { reason: 'reply_too_long' }
  }
  return { report: FENCED.exec(reply.text.trim())?.[1] ?? reply.text.trim() }
}

/** Reads one look at a chat. Whatever isn't a whole reply in time is incomplete, never a pass. */
export function reviewFromChat(
  chat: ChatReading,
  {
    asked,
    now,
    repliedAt,
    isLastLook
  }: {
    asked: Asked
    now: number
    /** When its reply was first seen, if the host doesn't say when it finished. */
    repliedAt: number | null
    isLastLook: boolean
  }
): ChatReview {
  if (!chat.found) {
    return { state: 'incomplete', reason: 'session_lost', durationMs: null }
  }
  const { state, startedAt, endedAt, newestTurn, limits, cost } = chat
  const incomplete = (reason: string): ChatReview => ({
    state: 'incomplete',
    reason,
    durationMs: between(startedAt, newestTurn?.finishedAt ?? endedAt)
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
  if (!newestTurn) {
    const isStarting = state === 'idle' && now - (millisecondsOf(startedAt) ?? 0) < STARTING_MS
    return isStarting ? { state: 'running' } : incomplete('no_report')
  }
  if (newestTurn.outcome === 'running') {
    return state === 'ended' ? incomplete('reply_failed') : { state: 'running' }
  }
  const unusable = unusableTurn(newestTurn, asked)
  if (unusable) {
    return incomplete(unusable)
  }
  const durationMs = between(startedAt, newestTurn.finishedAt)
  if (durationMs === null && !limits?.deadlineAt) {
    // Only a limit that the host kept proves that it was in time.
    return incomplete('time_unknown')
  }
  const mayStillCost =
    !cost.isComplete &&
    now - (millisecondsOf(newestTurn.finishedAt) ?? repliedAt ?? now) < LATE_COST_MS
  return mayStillCost && !isLastLook ? { state: 'running' } : { state: 'ended', durationMs }
}

/** Null unless the whole charge is known. Part of one would look like a cheap review. */
export function spendFromChat(chat: ChatReading): Spend {
  if (!chat.found) {
    return null
  }
  const { micros, currency, quality, isComplete } = chat.cost
  const isKnown =
    isComplete &&
    isCompleteQuality(quality) &&
    currency === 'USD' &&
    micros !== null &&
    Number.isSafeInteger(micros) &&
    micros >= 0
  return isKnown
    ? { currency, micros: String(micros), ...(quality === 'estimated' && { quality }) }
    : null
}
