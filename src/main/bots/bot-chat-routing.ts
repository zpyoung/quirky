import { BOT_CHAT_IDLE_MS } from '../../shared/bots/bot-limits'
import type { BotChannelThread, BotChat } from '../../shared/bots/bot-types'
import type { BotRuntimeDeps } from './bot-chats'
import { retireIdleBotChat } from './bot-idle-chats'
import type { BotStore } from './bot-store'
import type { BotTrigger } from './bot-trigger-queue'

/** The chat a trigger goes to: its named chat, its channel thread, the Home chat for a Home turn
 *  or a PR item's chat; null starts a new one. */
export function triggerChat(
  store: BotStore,
  trigger: BotTrigger,
  homeChat: () => BotChat | null
): BotChat | null {
  const { channel } = trigger
  if (channel !== undefined) {
    return store.chatByChannelThread(trigger.botId, channel.bindingId, channel.threadId)
  }
  const chatId =
    trigger.chatId ??
    (trigger.kind === 'home'
      ? homeChat()?.id
      : trigger.kind === 'pull-request' && trigger.itemId !== undefined
        ? (store.getItem(trigger.itemId)?.chatId ?? undefined)
        : undefined)
  return chatId === undefined ? null : store.getChat(chatId)
}

/**
 * Readies an existing chat for the trigger: an outsider's message never joins the owner's
 * session, a Gmail thread learns where to reply, and an idle session retires so the bot reads its
 * home again.
 */
export async function prepareTriggerChat(
  deps: BotRuntimeDeps,
  existing: BotChat,
  channel: BotChannelThread | undefined,
  now: number
): Promise<BotChat> {
  let chat = existing
  if (channel?.outsider != null && chat.channel?.outsider === null) {
    const sessionId = chat.sessionId
    chat = deps.store.retireSession(chat, channel)
    if (sessionId !== null) {
      await deps.launcher.close(sessionId)
    }
  }
  if (
    channel?.gmailReplyTo !== undefined &&
    chat.channel?.kind === 'gmail' &&
    chat.channel.gmailReplyTo === undefined
  ) {
    chat = { ...chat, channel: { ...chat.channel, gmailReplyTo: channel.gmailReplyTo } }
    deps.store.saveChat(chat)
  }
  return retireIdleBotChat(deps, chat, now - BOT_CHAT_IDLE_MS)
}

/** Points a PR item at the chat that follows it, so its later events wake the same chat. */
export function linkItemChat(store: BotStore, itemId: string, chatId: string, at: number): void {
  const item = store.getItem(itemId)
  if (item !== null && item.chatId !== chatId) {
    store.saveItem({ ...item, chatId, updatedAt: at })
  }
}
