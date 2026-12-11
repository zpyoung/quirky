import type { BotReviewSource } from './bot-review'

/** Standing workers under the avatar's gate, with chats per trigger and items per unit of work. */

export const BOT_CHANNEL_VALUES = ['home', 'avatar', 'timers', 'pull-requests'] as const
export type BotChannel = (typeof BOT_CHANNEL_VALUES)[number]

export const BOT_ITEM_STATUS_VALUES = [
  'planned',
  'working',
  'waiting',
  'watching',
  'needs-you',
  'snoozed',
  'done',
  'canceled'
] as const
export type BotItemStatus = (typeof BOT_ITEM_STATUS_VALUES)[number]
export const BOT_OPEN_ITEM_STATUSES: readonly BotItemStatus[] = [
  'planned',
  'working',
  'waiting',
  'watching',
  'needs-you',
  'snoozed'
]

/** Who started the work an item or chat carries. */
export const BOT_ASKER_VALUES = [
  'owner',
  'avatar',
  'timer',
  'outsider',
  'review',
  'pull-request'
] as const
export type BotAsker = (typeof BOT_ASKER_VALUES)[number]

export const BOT_EXTERNAL_CHANNEL_VALUES = ['slack', 'gmail'] as const
export type BotExternalChannel = (typeof BOT_EXTERNAL_CHANNEL_VALUES)[number]
export const BOT_CHAT_KIND_VALUES = [
  'home',
  'avatar',
  'timer',
  'review',
  'pull-request',
  ...BOT_EXTERNAL_CHANNEL_VALUES
] as const
export type BotChatKind = (typeof BOT_CHAT_KIND_VALUES)[number]

export const BOT_WAIT_KIND_VALUES = ['wait', 'reminder', 'check-back', 'schedule'] as const
export type BotWaitKind = (typeof BOT_WAIT_KIND_VALUES)[number]

export const BOT_WAIT_STATE_VALUES = ['pending', 'fired', 'expired', 'canceled'] as const
export type BotWaitState = (typeof BOT_WAIT_STATE_VALUES)[number]

/** An outsider-origin thread never regains owner authority. */
export const BOT_SESSION_ORIGIN_VALUES = ['owner', 'outsider'] as const
export type BotSessionOrigin = (typeof BOT_SESSION_ORIGIN_VALUES)[number]

/** A recurring run you confirmed. `rrule` uses the automation schedule's subset. */
export type BotSchedule = {
  rrule: string
  timezone: string
  summary: string
  /** Null while the bot has only proposed it; nothing fires until you confirm. */
  confirmedAt: number | null
  nextRunAt: number | null
}

export type BotDefinition = {
  id: string
  name: string
  /** The bot's soul: what it is for and what it must never do. Changed only with your confirmation. */
  instructions: string
  channels: BotChannel[]
  reviewSource?: BotReviewSource | null
  schedule: BotSchedule | null
  /** A template key for the first bots, null for one you wrote. */
  template: string | null
  model: string | null
  paused: boolean
  createdAt: number
  updatedAt: number
  /** Set on delete; a deleted bot keeps its chats readable and runs nothing. */
  deletedAt: number | null
}

export type BotItem = {
  id: string
  botId: string
  /** Per bot, from 1, so a title can say "Item 12". */
  number: number
  title: string
  askedBy: BotAsker
  asker?: string
  reviewSource?: BotReviewSource
  status: BotItemStatus
  /** What the item waits on, shown under Waiting: "until CI finishes". */
  waitingOn: string | null
  /** When the current Waiting episode began; the 3-day check-back counts from here. */
  waitingSince?: number | null
  /** Set once the episode's single check-back ran. */
  checkedBackAt?: number | null
  /** The question when the item needs you. */
  question: string | null
  chatId: string | null
  turns: number
  rewakes: number
  /** Set when a cap paused the item; it stays paused until you or the avatar resume it. */
  cappedAt: number | null
  closeNote: string | null
  /** The canonical URL of the pull request a Pull requests channel item follows. */
  prKey?: string | null
  createdAt: number
  updatedAt: number
  closedAt: number | null
}

export type BotChat = {
  id: string
  botId: string
  kind: BotChatKind
  title: string
  /** The chat engine session, null until the first trigger starts it. */
  sessionId: string | null
  /** The newest read-only transcript while a trigger chat has no live session. */
  lastSessionId?: string
  channel?: BotChannelThread
  tabId: string | null
  /** The item this chat's trigger carries or the chat opened; its turns count against that item's cap. */
  itemId?: string | null
  createdAt: number
  lastActiveAt: number
}

export type BotOutsider = { sender: string; text: string }

export type BotChannelThread = {
  kind: BotExternalChannel
  bindingId: string
  threadId: string
  outsider: BotOutsider | null
  gmailReplyTo?: { messageId: string; recipient: string } | undefined
}

export type BotMemoryProposal = {
  id: string
  chatId: string
  at: number
  fact: string
  source: string
}

export type BotWait = {
  id: string
  botId: string
  itemId: string | null
  chatId: string | null
  kind: BotWaitKind
  note: string
  dueAt: number
  /** True when the bot named no time and the wait runs to its 7-day expiry. */
  expiryOnly: boolean
  state: BotWaitState
  createdAt: number
  firedAt: number | null
}

export const BOT_ITEM_ACTIVITY_KINDS = [
  'opened',
  'status',
  'note',
  'wait',
  'capped',
  'journal',
  'asked',
  'answered',
  'review-event',
  'pr-event',
  'held',
  'message',
  'owner-read',
  'merged'
] as const
export type BotItemActivityKind = (typeof BOT_ITEM_ACTIVITY_KINDS)[number]

export type BotItemActivity = {
  id: string
  itemId: string
  at: number
  kind: BotItemActivityKind
  text: string
  settledItemId?: string
}

export type BotUsage = {
  botId: string
  turns: number
  wakes: number
  updatedAt: number
}

/** A bot the avatar drafted: shown word for word, created only when you press Create bot. */
export type BotDraft = {
  id: string
  name: string
  instructions: string
  channels: BotChannel[]
  schedule: Pick<BotSchedule, 'rrule' | 'timezone' | 'summary'> | null
  template: string | null
  createdAt: number
  state: 'pending' | 'created' | 'canceled'
}

/** The bot a gated session belongs to, as the gate's registry knows it. */
export type BotSessionRole = { botId: string; chatId: string } & (
  | { origin: 'owner' }
  | { origin: 'outsider'; outsider: BotOutsider }
)
