import { z } from 'zod'
import { botChannelThreadSchema } from '../../shared/bots/bot-schema'
import { BOT_ASKER_VALUES, BOT_CHAT_KIND_VALUES } from '../../shared/bots/bot-types'
import type { BotChannelThread, BotExternalChannel } from '../../shared/bots/bot-types'

/** One wake for a bot, as it is stored on its delivery row. */
export const botTriggerSchema = z
  .object({
    botId: z.string(),
    kind: z.enum(BOT_CHAT_KIND_VALUES),
    text: z.string(),
    title: z.string(),
    askedBy: z.enum(BOT_ASKER_VALUES),
    itemId: z.string().optional(),
    chatId: z.string().optional(),
    rewake: z.boolean().optional(),
    /** A workflow item's prompt; the drain delivers it through the workflow protocol, never the ordinary path. */
    workflow: z.literal(true).optional(),
    channel: botChannelThreadSchema.optional(),
    /** The assignment a wake carries, so metered dispatch charges the right budget. */
    assignment: z
      .object({
        assignmentId: z.string(),
        budgetRef: z.string().nullable(),
        /** The attempt it was sent for; absent on a wake queued before attempts were carried. */
        attempt: z.number().int().min(1).optional()
      })
      .optional()
  })
  .refine(({ kind, channel }) => {
    return kind === 'slack' || kind === 'gmail' ? channel?.kind === kind : channel === undefined
  })

export type BotTrigger = z.infer<typeof botTriggerSchema>

/** A provider-authenticated message, after its sender passed this bot's access policy. */
export type BotChannelDelivery = {
  botId: string
  kind: BotExternalChannel
  bindingId: string
  threadId: string
  eventId: string
  sender: string
  text: string
  title: string
  owner: boolean
  gmailReplyTo?: BotChannelThread['gmailReplyTo']
}
