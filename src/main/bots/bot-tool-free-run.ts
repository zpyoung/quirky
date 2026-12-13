import type { BotDefinition } from '../../shared/bots/bot-types'
import type { BotChatLauncher } from './bot-chat-launcher-port'
import { botTidyUpOrigin, type BotChatAgent } from './bot-mercury-admission'

/** Mercury tidy-up chats running now, by session, with the bot each belongs to. They have no bot
 *  chat record, so this is how the Mercury supervisor knows whose profile runs them. */
const mercuryToolFreeSessions = new Map<string, string>()

export function mercuryToolFreeBotOf(sessionId: string): string | null {
  return mercuryToolFreeSessions.get(sessionId) ?? null
}

/** One tool-free turn in the bot's home whose reply is read back as text; null on a timeout. */
export async function runBotToolFree(
  launcher: BotChatLauncher,
  toolFree: Map<string, (finished: boolean) => void>,
  run: { bot: BotDefinition; prompt: string; timeoutMs: number; agent: BotChatAgent },
  closeFailed: (error: unknown) => void
): Promise<string | null> {
  const { bot, prompt, timeoutMs, agent } = run
  const home = await launcher.ensureHome(bot)
  const sessionId = launcher.mintSessionId(agent)
  let timer: ReturnType<typeof setTimeout> | null = null
  const done = new Promise<boolean>((resolve) => {
    toolFree.set(sessionId, resolve)
    timer = setTimeout(() => resolve(false), timeoutMs)
    timer.unref()
  })
  if (agent !== 'claude') {
    mercuryToolFreeSessions.set(sessionId, bot.id)
  }
  try {
    await launcher.launch({
      home,
      sessionId,
      prompt,
      model: agent === 'claude' ? bot.model : null,
      title: `${bot.name} · Tidy-up`,
      agent,
      origin: botTidyUpOrigin(bot.id)
    })
    return (await done) ? await launcher.lastReply(sessionId) : null
  } finally {
    if (timer !== null) {
      clearTimeout(timer)
    }
    toolFree.delete(sessionId)
    await launcher.close(sessionId).catch(closeFailed)
    mercuryToolFreeSessions.delete(sessionId)
  }
}
