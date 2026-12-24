import { screenContextSchema } from './avatar-schema'
import {
  AVATAR_ORIGINAL_TEXT_MAX,
  AVATAR_SCREEN_CONTEXT_MAX_BYTES,
  type AvatarLogEntry,
  type InboxBatch,
  type ScreenContext
} from './avatar-types'
import { AVATAR_RULES_UPDATE_HEADER, isRulesUpdateText } from './avatar-visible-rules'

/** The `method` of the log entry that tells the avatar how a released call ended. */
export const AVATAR_HELD_CALL_METHOD = 'avatar.heldCall'

const SCREEN_CONTEXT_OPEN = '<screen-context>'
const SCREEN_CONTEXT_CLOSE = '</screen-context>'
const SCREEN_CONTEXT_LABEL_MAX = 200

/**
 * JSON with `<` and `>` escaped: text from agents, PRs, CI and repos stays inside string
 * literals, so it reads as data and can't close an envelope or start an instruction line.
 */
function escapedJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
}

function userActionOf(entry: AvatarLogEntry): Record<string, unknown> {
  const method = typeof entry.body.method === 'string' ? entry.body.method : 'unknown'
  return { ...entry.body, method, target: entry.target, at: entry.at }
}

/**
 * The text that wakes the avatar with a batch. Each item's original words are quoted as data,
 * and the envelope is JSON with `<` and `>` escaped so no item can end it early.
 */
export function formatInboxBatchEnvelope(
  batch: Pick<InboxBatch, 'batchId' | 'items' | 'userActions'>
): string {
  const payload = {
    items: batch.items.map((item) => ({
      id: item.id,
      kind: item.kind,
      source: item.source,
      floor: item.floor,
      blocked: item.blocked,
      originalText: item.originalText.slice(0, AVATAR_ORIGINAL_TEXT_MAX)
    })),
    userActions: batch.userActions.map(userActionOf)
  }
  return `<inbox-batch id=${escapedJson(batch.batchId)}>${escapedJson(payload)}</inbox-batch>`
}

const INBOX_BATCH_OPEN = '<inbox-batch id='
const INBOX_BATCH_ENVELOPE = /^<inbox-batch id=("(?:[^"\\\n<>]|\\.)*")>([^<>]*)<\/inbox-batch>\s*$/

/** A message Quirky wrote to the avatar, reduced to what the user would want to read of it. */
export type AvatarHostNote = {
  rulesChanged: boolean
  /** First line of each item Quirky passed on. */
  reports: string[]
  /** What the user chose on each card they acted on; null when the card gave no label. */
  answers: (string | null)[]
  /** How each call that outlived its turn on a card ended, which no user action may have caused. */
  heldCalls: AvatarHeldCallNote[]
}

export type AvatarHeldCallNote = 'ran' | 'unanswered' | 'not-run' | 'failed'

function heldCallNote(action: Record<string, unknown>): AvatarHeldCallNote {
  const { outcome } = action
  return outcome === 'ran' || outcome === 'unanswered' || outcome === 'failed' ? outcome : 'not-run'
}

function firstLine(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const line = value
    .split('\n')
    .map((part) => part.trim())
    .find((part) => part !== '')
  return line ?? null
}

function records(value: unknown): Record<string, unknown>[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  return value.every((entry) => typeof entry === 'object' && entry !== null)
    ? value.filter(
        (entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null
      )
    : null
}

function userActionAnswer(action: Record<string, unknown>): string | null {
  if (typeof action.answerLabel === 'string' && action.answerLabel.trim() !== '') {
    return action.answerLabel.trim()
  }
  const answer = action.answer
  return typeof answer === 'object' && answer !== null && 'text' in answer
    ? firstLine(answer.text)
    : null
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function readInboxBatchEnvelope(
  text: string
): Pick<AvatarHostNote, 'reports' | 'answers' | 'heldCalls'> | null {
  const match = INBOX_BATCH_ENVELOPE.exec(text)
  if (!match || typeof parseJson(match[1] ?? '') !== 'string') {
    return null
  }
  const payload = parseJson(match[2] ?? '')
  if (typeof payload !== 'object' || payload === null) {
    return null
  }
  const items = records('items' in payload ? payload.items : undefined)
  const userActions = records('userActions' in payload ? payload.userActions : undefined)
  if (items === null || userActions === null) {
    return null
  }
  return {
    reports: items.flatMap((item) => {
      const line = firstLine(item.originalText)
      return line === null ? [] : [line]
    }),
    answers: userActions.flatMap((action) =>
      action.method === AVATAR_HELD_CALL_METHOD ? [] : [userActionAnswer(action)]
    ),
    heldCalls: userActions.flatMap((action) =>
      action.method === AVATAR_HELD_CALL_METHOD ? [heldCallNote(action)] : []
    )
  }
}

/**
 * Reads a message that is wholly Quirky's own note to the avatar: an inbox-batch envelope, a
 * rules update, or a rules update then an envelope, exactly as Quirky writes them. Null when
 * anything else is in the text or nothing would be shown, so other words always stay visible.
 */
export function readAvatarHostNote(text: string): AvatarHostNote | null {
  const rulesChanged = text.startsWith(AVATAR_RULES_UPDATE_HEADER)
  const batchAt = rulesChanged ? text.indexOf(`\n\n${INBOX_BATCH_OPEN}`) : 0
  const rules = rulesChanged ? (batchAt === -1 ? text : text.slice(0, batchAt)) : ''
  if (rulesChanged && !isRulesUpdateText(rules)) {
    return null
  }
  const batch =
    batchAt === -1
      ? { reports: [], answers: [], heldCalls: [] }
      : readInboxBatchEnvelope(text.slice(rulesChanged ? batchAt + 2 : 0))
  if (batch === null) {
    return null
  }
  if (
    !rulesChanged &&
    batch.reports.length === 0 &&
    batch.answers.length === 0 &&
    batch.heldCalls.length === 0
  ) {
    return null
  }
  return { rulesChanged, ...batch }
}

function boundedScreenContext(ctx: ScreenContext): ScreenContext {
  const bounded = { ...ctx, label: ctx.label.slice(0, SCREEN_CONTEXT_LABEL_MAX) }
  if (byteLength(escapedJson(bounded)) <= AVATAR_SCREEN_CONTEXT_MAX_BYTES) {
    return bounded
  }
  const withoutFile = { ...bounded, file: null }
  if (byteLength(escapedJson(withoutFile)) <= AVATAR_SCREEN_CONTEXT_MAX_BYTES) {
    return withoutFile
  }
  return { ...withoutFile, label: '', tab: null }
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

/** Prefix for your message: the screen context as JSON of at most 2 KB, dropping the least useful parts first. */
export function formatScreenContextEnvelope(ctx: ScreenContext): string {
  return `${SCREEN_CONTEXT_OPEN}${escapedJson(boundedScreenContext(ctx))}${SCREEN_CONTEXT_CLOSE}`
}

/**
 * Split a leading screen-context envelope from a message. A missing or malformed envelope gives
 * `ctx: null` and the text unchanged, so it renders as plain text.
 */
export function parseScreenContextEnvelope(text: string): {
  ctx: ScreenContext | null
  rest: string
} {
  if (!text.startsWith(SCREEN_CONTEXT_OPEN)) {
    return { ctx: null, rest: text }
  }
  const closeAt = text.indexOf(SCREEN_CONTEXT_CLOSE)
  if (closeAt === -1) {
    return { ctx: null, rest: text }
  }
  const json = text.slice(SCREEN_CONTEXT_OPEN.length, closeAt)
  if (byteLength(json) > AVATAR_SCREEN_CONTEXT_MAX_BYTES) {
    return { ctx: null, rest: text }
  }
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return { ctx: null, rest: text }
  }
  const parsed = screenContextSchema.safeParse(raw)
  if (!parsed.success) {
    return { ctx: null, rest: text }
  }
  return {
    ctx: parsed.data,
    rest: text.slice(closeAt + SCREEN_CONTEXT_CLOSE.length).replace(/^\s+/, '')
  }
}

export type AvatarClaimMarker = {
  kind: 'checked' | 'relayed'
  id: string
  index: number
  length: number
}

/** Claim markers the avatar writes and Quirky draws: `[[checked:<id>]]` and `[[relayed:<id>]]`. */
export function findClaimMarkers(text: string): AvatarClaimMarker[] {
  const markers: AvatarClaimMarker[] = []
  for (const match of text.matchAll(/\[\[(checked|relayed):([A-Za-z0-9_-]{1,64})\]\]/g)) {
    const kind = match[1] === 'checked' ? 'checked' : 'relayed'
    markers.push({ kind, id: match[2] ?? '', index: match.index, length: match[0].length })
  }
  return markers
}
