import type { BotDefinition } from '../../shared/bots/bot-types'
import type { BotChatLauncher } from './bot-chats'

/** One tool-free turn in the bot's home whose reply is read back as text; null on a timeout. */
export async function runBotToolFree(
  launcher: BotChatLauncher,
  toolFree: Map<string, (finished: boolean) => void>,
  run: { bot: BotDefinition; prompt: string; timeoutMs: number },
  closeFailed: (error: unknown) => void
): Promise<string | null> {
  const { bot, prompt, timeoutMs } = run
  const home = await launcher.ensureHome(bot)
  const sessionId = launcher.mintSessionId()
  let timer: ReturnType<typeof setTimeout> | null = null
  const done = new Promise<boolean>((resolve) => {
    toolFree.set(sessionId, resolve)
    timer = setTimeout(() => resolve(false), timeoutMs)
    timer.unref()
  })
  try {
    await launcher.launch({
      home,
      sessionId,
      prompt,
      model: bot.model,
      title: `${bot.name} · Tidy-up`
    })
    return (await done) ? await launcher.lastReply(sessionId) : null
  } finally {
    if (timer !== null) {
      clearTimeout(timer)
    }
    toolFree.delete(sessionId)
    await launcher.close(sessionId).catch(closeFailed)
  }
}
