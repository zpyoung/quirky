import type { BotSessionRole } from '../../shared/bots/bot-types'
import type { BotRuntimeDeps } from './bot-chats'

/** The bot role a chat session holds, or null. A deleted bot's, a review's and a stale channel
 *  thread's chats hold none. */
export function botSessionRole(
  deps: Pick<BotRuntimeDeps, 'store' | 'channelIsCurrent'>,
  sessionId: string
): BotSessionRole | null {
  const chat = deps.store.chatBySession(sessionId)
  if (chat === null || chat.kind === 'review') {
    return null
  }
  const bot = deps.store.getBot(chat.botId)
  if (bot === null || bot.deletedAt !== null) {
    return null
  }
  const outsider = chat.channel?.outsider
  if ((chat.kind === 'slack' || chat.kind === 'gmail') && chat.channel?.kind !== chat.kind) {
    return null
  }
  if (chat.channel !== undefined && deps.channelIsCurrent?.(bot.id, chat.channel) === false) {
    return null
  }
  return outsider == null
    ? { botId: bot.id, chatId: chat.id, origin: 'owner' }
    : { botId: bot.id, chatId: chat.id, origin: 'outsider', outsider }
}
