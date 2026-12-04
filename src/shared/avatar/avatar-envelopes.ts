import { screenContextSchema } from './avatar-schema'
import {
  AVATAR_ORIGINAL_TEXT_MAX,
  AVATAR_SCREEN_CONTEXT_MAX_BYTES,
  type AvatarLogEntry,
  type InboxBatch,
  type ScreenContext
} from './avatar-types'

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

function userActionOf(entry: AvatarLogEntry): { method: string; target: unknown; at: number } {
  const method = typeof entry.body.method === 'string' ? entry.body.method : 'unknown'
  return { method, target: entry.target, at: entry.at }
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
