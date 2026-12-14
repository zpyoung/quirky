import { BOT_SEED_JOURNAL_LINES } from '../../shared/bots/bot-limits'
import { buildBotSeed } from '../../shared/bots/bot-seed'
import type { BotChat, BotDefinition, BotItem } from '../../shared/bots/bot-types'
import { createTimeOrderedId } from '../time-ordered-id'
import type { BotHomeFiles } from './bot-home'
import type { BotTrigger } from './bot-trigger-queue'

/**
 * The record and first prompt of a chat a trigger starts, or restarts in `existing`'s place. An
 * outsider's or a review's chat reads none of the bot's memory, journal or items.
 */
export async function newBotChatSeed(input: {
  files: BotHomeFiles
  openItems: () => BotItem[]
  bot: BotDefinition
  trigger: BotTrigger
  existing: BotChat | null
  review: boolean
  sessionId: string
  /** The id the caller already recorded for a new chat. */
  chatId?: string
  at: number
}): Promise<{ chat: BotChat; prompt: string }> {
  const { files, bot, trigger, existing, review, sessionId, at } = input
  const chat: BotChat = {
    id: existing?.id ?? input.chatId ?? createTimeOrderedId('bchat_', at),
    botId: bot.id,
    kind: existing?.kind ?? trigger.kind,
    title: existing?.title ?? trigger.title,
    sessionId,
    tabId: null,
    itemId: trigger.itemId ?? existing?.itemId ?? null,
    createdAt: existing?.createdAt ?? at,
    lastActiveAt: at
  }
  const channel = existing?.channel ?? trigger.channel
  if (channel !== undefined) {
    chat.channel = channel
  }
  const bare = channel?.outsider != null || review
  const prompt = buildBotSeed({
    bot,
    chatKind: chat.kind,
    memory: bare ? '' : await files.readMemory(),
    journal: bare ? [] : await files.recentJournal(BOT_SEED_JOURNAL_LINES),
    openItems: bare ? [] : input.openItems(),
    outsider: channel?.outsider != null,
    trigger: trigger.text
  })
  return { chat, prompt }
}
