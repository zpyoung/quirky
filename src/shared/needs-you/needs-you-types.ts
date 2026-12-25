import { PLUGIN_CHOICE_SOURCE_KIND, PLUGIN_CONSENT_SOURCE_KIND } from '../avatar/avatar-hold-keys'
import type { InboxItem, InboxItemKind, InboxItemState } from '../avatar/avatar-types'

export const NEEDS_YOU_SURFACE_VALUES = ['desktop', 'phone', 'terminal', 'chat'] as const
export const NEEDS_YOU_ANSWERER_VALUES = ['you', 'avatar', 'rule', 'source'] as const
export const NEEDS_YOU_RESOLUTION_REASON_VALUES = [
  'answered',
  'cleared',
  'opened',
  'withdrawn',
  'timed-out',
  'source-gone',
  'checks-green'
] as const

/** Where you acted: this app's window, your phone, the agent's terminal, or the chat itself. */
export type NeedsYouSurface = (typeof NEEDS_YOU_SURFACE_VALUES)[number]
export type NeedsYouAnswerer = (typeof NEEDS_YOU_ANSWERER_VALUES)[number]

export type NeedsYouResolution = {
  by: NeedsYouAnswerer
  surface?: NeedsYouSurface
  ruleId?: string
  answerLabel?: string
  reason?: (typeof NEEDS_YOU_RESOLUTION_REASON_VALUES)[number]
  at: number
}

export type NeedsYouGroup = 'blocking' | 'update'
export type NeedsYouAnswerShape = 'options' | 'approve-reject' | 'allow-deny' | 'none'

/** An inbox item as every Needs you surface reads it, with the fields hosts and clients must agree on. */
export type NeedsYouItem = InboxItem & {
  group: NeedsYouGroup
  answerShape: NeedsYouAnswerShape
  counted: boolean
  waitStartAt: number
  /** Whether the plugin that asked has your answer; only on an answered plugin approval. */
  answerDelivery?: NeedsYouAnswerDelivery
}

/** `unconfirmed` means nothing proves the plugin got it. */
export type NeedsYouAnswerDelivery = 'pending' | 'acknowledged' | 'unconfirmed'

export type NeedsYouStreamFrame =
  | { type: 'ready'; cursor: string }
  | { type: 'item'; item: NeedsYouItem; cursor: string }
  | { type: 'gap' }

/**
 * `InboxItemSource.kind` of a `chat-prompt` item that asks to allow or deny a tool call. Any other
 * chat prompt with answer options is a question; one without options needs its chat.
 */
export const CHAT_PROMPT_APPROVAL_SOURCE_KIND = 'chat-approval'
export const CHAT_PROMPT_QUESTION_SOURCE_KIND = 'chat-question'

/** A chat agent's finished turn that ends on a question in prose, answered by your next message. */
export const CHAT_PROSE_QUESTION_SOURCE_KIND = 'chat-prose-question'

/** A terminal question with host-stamped choices and a guarded answer channel. */
export const TERMINAL_QUESTION_SOURCE_KIND = 'terminal-question'

/** A complete terminal Bash permission with a guarded, one-time Yes/No answer channel. */
export const TERMINAL_APPROVAL_SOURCE_KIND = 'terminal-approval'

/**
 * A terminal agent's finished turn that ends on a question in prose, answered by typing a reply at
 * its prompt. Its answer shape stays `none` so clients that predate the reply box keep Go to terminal.
 */
export const TERMINAL_REPLY_SOURCE_KIND = 'terminal-reply'

/** Whether the item takes a typed reply its host sends to the waiting terminal agent. */
export function acceptsTerminalReply(
  item: Pick<InboxItem, 'kind' | 'source' | 'answerOptions'>
): boolean {
  return (
    item.kind === 'permission' &&
    item.source.kind === TERMINAL_REPLY_SOURCE_KIND &&
    (item.answerOptions?.length ?? 0) === 0
  )
}

const UPDATE_KINDS: ReadonlySet<InboxItemKind> = new Set([
  'finished',
  'failed',
  'agent-finished',
  'ci-failing',
  'pr-ready',
  'pr-merged'
])

/** Open states that block work, including questions the avatar is still considering. */
const COUNTED_STATES: ReadonlySet<InboxItemState> = new Set([
  'held',
  'direct',
  'batched',
  'delivered-direct'
])

export function needsYouGroupOf(kind: InboxItemKind, blocked = false): NeedsYouGroup {
  if (kind === 'ci-failing' && blocked) {
    return 'blocking'
  }
  return UPDATE_KINDS.has(kind) ? 'update' : 'blocking'
}

/**
 * How a row answers an item. `reopened` takes a free-text note, which is why it has the options
 * shape with no fixed options; a prompt without a guarded answer channel and every update have none.
 */
export function needsYouAnswerShapeOf(
  item: Pick<InboxItem, 'kind' | 'source' | 'answerOptions'>
): NeedsYouAnswerShape {
  switch (item.kind) {
    case 'ask':
    case 'workstream-decision':
    case 'workstream-escalation':
    case 'heimdall-escalation':
    case 'loop-needs-you':
    case 'loop-paused':
    case 'loop-cap':
    case 'reopened':
      return 'options'
    case 'heimdall-approval':
      return 'approve-reject'
    case 'approval':
      if (item.source.kind === PLUGIN_CONSENT_SOURCE_KIND) {
        return 'none'
      }
      // older clients ignore this and show approve and reject, which the broker maps back
      return item.source.kind === PLUGIN_CHOICE_SOURCE_KIND ? 'options' : 'approve-reject'
    case 'chat-prompt':
      if ((item.answerOptions?.length ?? 0) === 0) {
        return 'none'
      }
      return item.source.kind === CHAT_PROMPT_APPROVAL_SOURCE_KIND ? 'allow-deny' : 'options'
    case 'permission':
      if (item.source.kind === TERMINAL_APPROVAL_SOURCE_KIND && item.answerOptions?.length) {
        return 'allow-deny'
      }
      return item.source.kind === TERMINAL_QUESTION_SOURCE_KIND && item.answerOptions?.length
        ? 'options'
        : 'none'
    case 'failed':
    case 'finished':
    case 'agent-finished':
    case 'ci-failing':
    case 'pr-ready':
    case 'pr-merged':
      return 'none'
  }
}

/** When the reported event happened, never later than the item was recorded. */
function waitStartOf(item: InboxItem): number {
  const { occurredAt, createdAt } = item
  return occurredAt !== undefined && Number.isFinite(occurredAt)
    ? Math.min(occurredAt, createdAt)
    : createdAt
}

/** The item with its group, answer shape, whether it counts, and when its wait began. Pure, so host and clients agree. */
export function needsYouItemView(item: InboxItem): NeedsYouItem {
  const group = needsYouGroupOf(item.kind, item.blocked)
  return {
    ...item,
    group,
    answerShape: needsYouAnswerShapeOf(item),
    counted: group === 'blocking' && COUNTED_STATES.has(item.state),
    waitStartAt: waitStartOf(item)
  }
}

/** The number the titlebar and the phone tab show: all open blocking items, never updates. */
export function countNeedsYou(items: readonly NeedsYouItem[]): number {
  return items.filter((item) => item.counted).length
}

/** Worktree and folder-workspace keys that have a counted blocking item, for the sidebar's Needs-you filter. */
export function worktreeKeysWaiting(items: readonly NeedsYouItem[]): Set<string> {
  const keys = new Set<string>()
  for (const item of items) {
    const key = item.origin?.worktreeId ?? item.source.worktreeId
    if (item.counted && key) {
      keys.add(key)
    }
  }
  return keys
}
