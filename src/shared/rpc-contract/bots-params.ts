import { z } from 'zod'
import {
  BotGmailBindingInput,
  BotGmailMailboxSchema,
  type BotGmailSettings
} from '../bots/bot-gmail-config'
import { BOT_INSTRUCTIONS_MAX, BOT_NAME_MAX } from '../bots/bot-limits'
import { botReviewSelectionSchema, type BotReviewRepository } from '../bots/bot-review'
import { SlackBindingInput, type BotSlackSettings } from '../bots/bot-slack-config'
import {
  BOT_CHANNEL_VALUES,
  type BotChat,
  type BotDefinition,
  type BotDraft,
  type BotItem,
  type BotItemActivity,
  type BotMemoryProposal,
  type BotOutsider,
  type BotUsage,
  type BotWait
} from '../bots/bot-types'
import type { BotWorker } from '../bots/bot-worker'
import type { BotDeliveryView } from '../bots/bot-delivery-types'
import {
  BOT_ASSIGNMENT_ACCEPTANCE_MAX,
  BOT_ASSIGNMENT_KINDS,
  BOT_ASSIGNMENT_TITLE_MAX,
  type BotAssignmentView
} from '../bots/bot-assignment-types'

const NonEmpty = z.string().trim().min(1)
const Empty = z.object({}).strict()
const BotId = z.object({ botId: NonEmpty }).strict()

/** One bot as the Bots section lists it. */
export type BotSummary = {
  bot: BotDefinition
  openItems: number
  needsYou: number
  working: boolean
  newestLine: string | null
  lastActiveAt: number | null
}

export const BotsListParams = Empty
export type BotsListResult = { bots: BotSummary[]; allPaused: boolean; drafts: BotDraft[] }

export const BotsGetParams = BotId
export type BotMemoryHistoryEntry = {
  id: string
  at: number
  kind: string
  summary: string
  undone: boolean
}
export type BotsGetResult = {
  bot: BotDefinition
  allPaused: boolean
  items: BotItem[]
  chats: BotChat[]
  waits: BotWait[]
  usage: BotUsage
  memory: string
  journal: string[]
  history: BotMemoryHistoryEntry[]
  memoryProposals?: BotMemoryProposal[]
  slack?: BotSlackSettings
  gmail?: BotGmailSettings
  reviewRepositories?: BotReviewRepository[]
  tidyUp: { lastSlot: number; lastResult: string } | null
  queued: number
  /** The bot's deliveries still open, and stopped ones that need you. Absent from older hosts. */
  deliveries?: BotDeliveryView[]
  /** The soonest Quirky will next wake the bot, or null when nothing is set. Absent from older hosts. */
  nextWakeAt?: number | null
  homeChatId: string | null
  /** An edit to SOUL.md on disk that waits for your Apply or Discard. Absent from older hosts. */
  soulPending?: BotSoulPending | null
  /** Where SOUL.md lives, for the "Edit in" hint. Absent from older hosts. */
  soulPath?: string | null
}

/** A SOUL.md edit, shown as a line diff against the instructions the bot runs on. */
export type BotSoulPending = {
  /** sha256 of the file on disk; Apply and Discard name it so a newer edit is never settled blind. */
  hash: string
  current: string
  proposed: string
  detectedAt: number
  error: 'empty' | 'too-long' | null
}

export const BotsChatsParams = BotId.extend({
  before: z.object({ id: NonEmpty, lastActiveAt: z.number() }).optional()
})
export type BotsChatsResult = {
  home: BotChat | null
  chats: BotChat[]
  workers: BotWorker[]
  older: number
}

export const BotsLegacyPurgeParams = z
  .object({
    kind: z.enum(['session', 'ask']),
    id: NonEmpty
  })
  .strict()
export type BotLegacyRecord =
  | { kind: 'session'; id: string; title: string; worktreeId: string }
  | { kind: 'ask'; id: string; title: string }
export type BotsLegacyRecordsResult = { records: BotLegacyRecord[] }

export const BotsItemParams = z.object({ itemId: NonEmpty }).strict()
export type BotsItemResult = {
  item: BotItem
  activity: BotItemActivity[]
  waits: BotWait[]
  outsider?: BotOutsider
}

/** Creating a bot sends exactly the words you were shown; a draft id marks the avatar's draft created. */
export const BotsCreateParams = z
  .object({
    draftId: NonEmpty.optional(),
    name: z.string().trim().min(1).max(BOT_NAME_MAX),
    instructions: z.string().trim().min(1).max(BOT_INSTRUCTIONS_MAX),
    channels: z.array(z.enum(BOT_CHANNEL_VALUES)).max(BOT_CHANNEL_VALUES.length),
    template: NonEmpty.nullable().optional()
  })
  .strict()
export type BotsCreateResult = { bot: BotDefinition }

export const BotsDraftCancelParams = z.object({ draftId: NonEmpty }).strict()

export const BotsUpdateParams = z
  .object({
    botId: NonEmpty,
    name: z.string().trim().min(1).max(BOT_NAME_MAX).optional(),
    instructions: z.string().trim().min(1).max(BOT_INSTRUCTIONS_MAX).optional(),
    channels: z.array(z.enum(BOT_CHANNEL_VALUES)).max(BOT_CHANNEL_VALUES.length).optional(),
    reviewSource: botReviewSelectionSchema.nullable().optional(),
    model: z.string().trim().min(1).nullable().optional()
  })
  .strict()
export type BotsBotResult = { bot: BotDefinition }

export const BotsSetPausedParams = z.object({ botId: NonEmpty, paused: z.boolean() }).strict()
export const BotsSetAllPausedParams = z.object({ paused: z.boolean() }).strict()
export const BotsDeleteParams = BotId
export const BotsScheduleParams = BotId
export const BotsItemResumeParams = z.object({ itemId: NonEmpty }).strict()
export const BotsMemoryUndoParams = z.object({ botId: NonEmpty, rowId: NonEmpty }).strict()
export const BotsMemoryReviewParams = BotId.extend({ proposalId: NonEmpty, accept: z.boolean() })
export const BotsGmailConnectParams = z.object({}).strict()
export const BotsGmailConfigureParams = BotId.extend({
  expectedBindingId: z.uuid().nullable(),
  binding: BotGmailBindingInput.nullable()
})
export const BotsGmailDisconnectParams = z.object({ accountEmail: BotGmailMailboxSchema }).strict()
export const BotsGmailGrantParams = BotId.extend({ recipient: BotGmailMailboxSchema })
export const BotsSlackConnectParams = z.object({}).strict()
export const BotsSlackConfigureParams = BotId.extend({
  expectedBindingId: z.uuid().nullable(),
  binding: SlackBindingInput.nullable()
})
export const BotsSlackDisconnectParams = z
  .object({ workspaceId: SlackBindingInput.shape.workspaceId })
  .strict()
export const BotsSoulSettleParams = BotId.extend({ hash: z.string().regex(/^[0-9a-f]{64}$/) })
export const BotsTidyNowParams = BotId
export const BotsDeliveryParams = BotId.extend({
  deliveryId: z.string().min(1).max(128),
  action: z.enum(['retry', 'discard', 'confirm'])
})
export const BotsHomeChatParams = BotId
/** A bot's assignment trees, or every tree touching one workstream; name exactly one. */
export const BotsAssignmentsParams = z
  .object({ botId: NonEmpty.optional(), workstreamId: NonEmpty.optional() })
  .strict()
export type BotsAssignmentsResult = { assignments: BotAssignmentView[] }
/**
 * You hand a bot an assignment, top-level or under one already open, within that one's terms;
 * `requestId` makes a resend open nothing new.
 */
export const BotsAssignParams = z
  .object({
    botId: NonEmpty,
    requestId: z.string().trim().min(8).max(128),
    parentAssignmentId: z.string().trim().min(1).max(64).nullable().optional(),
    title: z.string().trim().min(1).max(BOT_ASSIGNMENT_TITLE_MAX),
    kind: z.enum(BOT_ASSIGNMENT_KINDS).optional(),
    acceptance: z.array(z.string().trim().min(1).max(500)).max(BOT_ASSIGNMENT_ACCEPTANCE_MAX),
    workstreamId: NonEmpty.nullable().optional(),
    permittedActions: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    deadlineAt: z.number().int().positive().nullable().optional(),
    budgetRef: z.string().trim().min(1).max(200).nullable().optional()
  })
  .strict()
export type BotsAssignResult = { assignment: BotAssignmentView }
export const BotsAssignmentActionParams = z
  .object({
    assignmentId: z.string().trim().min(1).max(64),
    action: z.enum(['cancel', 'retry']),
    reason: z.string().trim().min(1).max(500).optional()
  })
  .strict()
export type BotsHomeChatResult = { sessionId: string; tabId: string | null; worktreeId: string }
export type BotsOkResult = { ok: boolean; result?: string }
