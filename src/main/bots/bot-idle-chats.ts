import type { BotChat } from '../../shared/bots/bot-types'
import type { BotRuntimeDeps } from './bot-chats'

export async function retireIdleBotChat(
  { launcher, store }: Pick<BotRuntimeDeps, 'launcher' | 'store'>,
  chat: BotChat,
  before: number
): Promise<BotChat> {
  const sessionId = chat.sessionId
  if (sessionId === null || chat.kind === 'home' || chat.lastActiveAt > before) {
    return chat
  }
  if (await launcher.holdsLostTurn?.(sessionId)) {
    return chat
  }
  let latest = chat
  await launcher.retireIdle(sessionId, () => {
    const current = store.getChat(chat.id)
    if (current?.sessionId !== sessionId || current.lastActiveAt > before) {
      return false
    }
    latest = store.retireSession(current)
    return true
  })
  return latest
}
