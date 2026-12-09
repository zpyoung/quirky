import { BOT_CHAT_KIND_VALUES, type BotAsker, type BotChatKind } from '../../shared/bots/bot-types'
import type { BotSideStore } from './bot-side-store'

export const QUEUE_KEY_PREFIX = 'queue:'
/** Triggers a paused bot may hold; past that, new work closes with a note instead of piling up. */
export const BOT_QUEUE_MAX = 50

/** What starts work in a bot: your Home chat message, the avatar's message, or a timer. */
export type BotTrigger = {
  botId: string
  kind: BotChatKind
  /** The words the chat reads first, after the seed for a new chat. */
  text: string
  title: string
  askedBy: BotAsker
  /** The item a timer or answer is for; its caps are checked before the chat wakes. */
  itemId?: string
  /** Send into this chat instead of starting a new one (answers, the Home chat). */
  chatId?: string
  /** A timer wake, which counts against the item's re-wake cap. */
  rewake?: boolean
}

function isTrigger(value: unknown): value is BotTrigger {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'botId') === 'string' &&
    typeof Reflect.get(value, 'text') === 'string' &&
    BOT_CHAT_KIND_VALUES.some((kind) => kind === Reflect.get(value, 'kind')) &&
    typeof Reflect.get(value, 'title') === 'string'
  )
}

/** Each bot's triggers that wait while it is paused, or after a wake failed, kept in `bots.db`. */
export class BotTriggerQueue {
  constructor(private readonly store: Pick<BotSideStore, 'getSetting' | 'setSetting'>) {}

  list(botId: string): BotTrigger[] {
    const queued = this.store.getSetting(`${QUEUE_KEY_PREFIX}${botId}`)
    return Array.isArray(queued) ? queued.filter(isTrigger) : []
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

  clear(botId: string): void {
    this.store.setSetting(`${QUEUE_KEY_PREFIX}${botId}`, [])
  }
}
