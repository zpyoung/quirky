import { z } from 'zod'
import { openEnum, salvagingArray } from '../zod-salvage'
import { botReviewSourceSchema } from './bot-review'
import {
  BOT_ASKER_VALUES,
  BOT_EXTERNAL_CHANNEL_VALUES,
  BOT_CHANNEL_VALUES,
  BOT_CHAT_KIND_VALUES,
  BOT_ITEM_STATUS_VALUES,
  BOT_WAIT_KIND_VALUES,
  BOT_WAIT_STATE_VALUES,
  type BotChat,
  type BotDefinition,
  type BotDraft,
  type BotItem,
  type BotItemActivity,
  type BotSchedule,
  type BotWait
} from './bot-types'

const botOutsiderSchema = z.object({ sender: z.string(), text: z.string() })

export const botChannelThreadSchema = z.object({
  kind: z.enum(BOT_EXTERNAL_CHANNEL_VALUES),
  bindingId: z.string(),
  threadId: z.string(),
  outsider: botOutsiderSchema.nullable(),
  gmailReplyTo: z.object({ messageId: z.string(), recipient: z.string() }).optional()
})

const scheduleFields = {
  rrule: z.string(),
  timezone: z.string(),
  summary: z.string()
}

export const botScheduleSchema: z.ZodType<BotSchedule, unknown> = z.looseObject({
  ...scheduleFields,
  confirmedAt: z.number().nullable(),
  nextRunAt: z.number().nullable()
})

// a channel this build doesn't know is dropped rather than read as another
const channelsSchema = salvagingArray(z.enum(BOT_CHANNEL_VALUES))

export const botDefinitionSchema: z.ZodType<BotDefinition, unknown> = z.looseObject({
  id: z.string(),
  name: z.string(),
  instructions: z.string(),
  channels: channelsSchema,
  reviewSource: botReviewSourceSchema.nullable().optional(),
  schedule: botScheduleSchema.nullable(),
  template: z.string().nullable(),
  model: z.string().nullable(),
  paused: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
  deletedAt: z.number().nullable()
})

export const botItemSchema: z.ZodType<BotItem, unknown> = z.looseObject({
  id: z.string(),
  botId: z.string(),
  number: z.number(),
  title: z.string(),
  askedBy: openEnum(BOT_ASKER_VALUES, 'owner'),
  asker: z.string().optional(),
  reviewSource: botReviewSourceSchema.optional(),
  // an unknown status reads as needing you, so it can still be seen and answered
  status: openEnum(BOT_ITEM_STATUS_VALUES, 'needs-you'),
  waitingOn: z.string().nullable(),
  waitingSince: z.number().nullable().optional(),
  checkedBackAt: z.number().nullable().optional(),
  question: z.string().nullable(),
  chatId: z.string().nullable(),
  turns: z.number(),
  rewakes: z.number(),
  cappedAt: z.number().nullable(),
  closeNote: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  closedAt: z.number().nullable()
})

export const botChatSchema: z.ZodType<BotChat, unknown> = z.looseObject({
  id: z.string(),
  channel: botChannelThreadSchema.optional(),
  botId: z.string(),
  kind: openEnum(BOT_CHAT_KIND_VALUES, 'avatar'),
  title: z.string(),
  sessionId: z.string().nullable(),
  lastSessionId: z.string().optional(),
  tabId: z.string().nullable(),
  itemId: z.string().nullable().optional(),
  createdAt: z.number(),
  lastActiveAt: z.number()
})

export const botWaitSchema: z.ZodType<BotWait, unknown> = z.looseObject({
  id: z.string(),
  botId: z.string(),
  itemId: z.string().nullable(),
  chatId: z.string().nullable(),
  kind: openEnum(BOT_WAIT_KIND_VALUES, 'wait'),
  note: z.string(),
  dueAt: z.number(),
  expiryOnly: z.boolean(),
  state: openEnum(BOT_WAIT_STATE_VALUES, 'canceled'),
  createdAt: z.number(),
  firedAt: z.number().nullable()
})

export const botItemActivitySchema: z.ZodType<BotItemActivity, unknown> = z.looseObject({
  id: z.string(),
  itemId: z.string(),
  at: z.number(),
  kind: openEnum(
    ['opened', 'status', 'note', 'wait', 'capped', 'journal', 'asked', 'answered', 'review-event'],
    'note'
  ),
  text: z.string(),
  settledItemId: z.string().optional()
})

export const botDraftSchema: z.ZodType<BotDraft, unknown> = z.looseObject({
  id: z.string(),
  name: z.string(),
  instructions: z.string(),
  channels: channelsSchema,
  schedule: z.looseObject(scheduleFields).nullable(),
  template: z.string().nullable(),
  createdAt: z.number(),
  state: openEnum(['pending', 'created', 'canceled'], 'canceled')
})
