import { z } from 'zod'
import { botChannelThreadSchema } from '../../shared/bots/bot-schema'
import { BOT_ASKER_VALUES, BOT_CHAT_KIND_VALUES } from '../../shared/bots/bot-types'
import type { BotChannelThread, BotExternalChannel } from '../../shared/bots/bot-types'
import type { BotSideStore } from './bot-side-store'

export const QUEUE_KEY_PREFIX = 'queue:'
/** Triggers a paused bot may hold; past that, new work closes with a note instead of piling up. */
export const BOT_QUEUE_MAX = 50

const triggerSchema = z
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
    channel: botChannelThreadSchema.optional()
  })
  .refine(({ kind, channel }) => {
    return kind === 'slack' || kind === 'gmail' ? channel?.kind === kind : channel === undefined
  })

export type BotTrigger = z.infer<typeof triggerSchema>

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

/** Each bot's triggers that wait while it is paused, or after a wake failed, kept in `bots.db`. */
export class BotTriggerQueue {
  constructor(private readonly store: Pick<BotSideStore, 'getSetting' | 'setSetting'>) {}

  list(botId: string): BotTrigger[] {
    const queued = this.store.getSetting(`${QUEUE_KEY_PREFIX}${botId}`)
    return Array.isArray(queued)
      ? queued.flatMap((row: unknown) => {
          const result = triggerSchema.safeParse(row)
          return result.success ? [result.data] : []
        })
      : []
  }

  /** Adds a trigger at the back; false when the bot's queue is full. */
  push(trigger: BotTrigger): boolean {
    const queued = this.list(trigger.botId)
    if (queued.length >= BOT_QUEUE_MAX) {
      return false
    }
    this.store.setSetting(`${QUEUE_KEY_PREFIX}${trigger.botId}`, [...queued, trigger])
    return true
  }

  /** Removes and returns up to `limit` triggers from the front. */
  take(botId: string, limit: number): BotTrigger[] {
    const queued = this.list(botId)
    if (queued.length === 0) {
      return []
    }
    this.store.setSetting(`${QUEUE_KEY_PREFIX}${botId}`, queued.slice(limit))
    return queued.slice(0, limit)
  }

  requeue(trigger: BotTrigger): void {
    this.store.setSetting(`${QUEUE_KEY_PREFIX}${trigger.botId}`, [
      trigger,
      ...this.list(trigger.botId)
    ])
  }

  count(botId: string): number {
    return this.list(botId).length
  }

  dropBinding(botId: string, bindingId: string, chatIds: ReadonlySet<string>): void {
    const queued = this.list(botId)
    const kept = queued.filter(
      (trigger) =>
        trigger.channel?.bindingId !== bindingId &&
        (trigger.chatId === undefined || !chatIds.has(trigger.chatId))
    )
    if (kept.length !== queued.length) {
      this.store.setSetting(`${QUEUE_KEY_PREFIX}${botId}`, kept)
    }
  }

  clear(botId: string): void {
    this.store.setSetting(`${QUEUE_KEY_PREFIX}${botId}`, [])
  }
}
