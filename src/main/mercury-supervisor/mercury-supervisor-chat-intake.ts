import type { BotChat, BotDefinition } from '../../shared/bots/bot-types'
import type { MercuryEngine } from '../../shared/mercury-profiles'
import type { BotTrigger } from '../bots/bot-trigger-queue'

/** What routing a message into a Mercury bot chat needs of the Bots runtime on this host. */
export type MercuryBotIntake = {
  /** The bot chat whose current session this is; null for a retired, tidy-up or avatar session. */
  chatBySession(sessionId: string): Pick<BotChat, 'id' | 'botId' | 'kind' | 'channel'> | null
  getBot(botId: string): Pick<BotDefinition, 'id' | 'name' | 'deletedAt'> | null
  engine(botId: string): MercuryEngine
  admits(trigger: BotTrigger): { ok: true } | { ok: false; reason: string }
  /** The bot's durable delivery intake, deduplicated by `occurrenceKey`. */
  deliver(occurrence: {
    occurrenceKey: string
    source: 'avatar'
    trigger: BotTrigger
  }): Promise<Pick<BotChat, 'id'> | null>
}

export type MercuryChatRoute =
  | { kind: 'not-mercury' }
  | { kind: 'delivered'; chatId: string }
  | { kind: 'refused'; reason: string }

let intake: MercuryBotIntake | null = null

export function bindMercuryBotIntake(next: MercuryBotIntake | null): void {
  intake = next
}

/**
 * Routes a message the avatar, or a bot through it, addresses to a Mercury chat. Who pays comes
 * from the chat's own record, never from the sender: only a bot's current, ordinary chat on its
 * Mercury engine takes one, through that bot's durable intake and its own metered limits. Every
 * other Mercury session (the avatar's, a tidy-up, one a reset retired) refuses it.
 */
export async function routeMercuryChatMessage(input: {
  sessionId: string
  onMercury: boolean
  text: string
  operationId: string
}): Promise<MercuryChatRoute> {
  if (!input.onMercury) {
    return { kind: 'not-mercury' }
  }
  const refused = (reason: string): MercuryChatRoute => ({ kind: 'refused', reason })
  if (intake === null) {
    return refused("Bots aren't running on this computer, so that Mercury chat can't take it.")
  }
  const chat = intake.chatBySession(input.sessionId)
  if (chat === null) {
    return refused(
      "That Mercury chat isn't a bot's current conversation, so nothing can pay for it."
    )
  }
  if (chat.kind === 'review' || chat.channel !== undefined) {
    return refused('That chat answers only its own review or channel. Use bot_message instead.')
  }
  const bot = intake.getBot(chat.botId)
  if (bot === null || bot.deletedAt !== null || intake.engine(bot.id) !== 'mercury') {
    return refused('That bot chat no longer runs on Mercury.')
  }
  const trigger: BotTrigger = {
    botId: bot.id,
    kind: 'avatar',
    askedBy: 'avatar',
    chatId: chat.id,
    title: input.text.split('\n')[0]?.slice(0, 60) ?? 'Message',
    text: input.text
  }
  const admitted = intake.admits(trigger)
  if (!admitted.ok) {
    return refused(`${bot.name} can't take Mercury work now (${admitted.reason}).`)
  }
  const delivered = await intake.deliver({
    occurrenceKey: `avatar-chat:${input.operationId}`,
    source: 'avatar',
    trigger
  })
  return { kind: 'delivered', chatId: delivered?.id ?? chat.id }
}
