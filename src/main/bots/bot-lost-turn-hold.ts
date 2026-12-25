import type { BotChat } from '../../shared/bots/bot-types'
import type { MercuryTriggerBlock } from '../../shared/mercury-profiles'
import type { BotRuntimeDeps } from './bot-chats'
import type { BotDeliverOutcome, BotDeliveryAttempt } from './bot-delivery-attempt'
import { botChatAgent } from './bot-mercury-admission'

const HELD = 'unresolved-turn' satisfies MercuryTriggerBlock

/**
 * Holds a trigger while its chat has a turn whose outcome Mercury lost, or null when it has none.
 * Only your next message in that chat settles the turn, so starting another chat in its place
 * would leave it where nobody can.
 */
export async function holdForLostTurn(
  { launcher, mercury }: Pick<BotRuntimeDeps, 'launcher' | 'mercury'>,
  chat: BotChat | null,
  attempt: BotDeliveryAttempt | undefined,
  defer: () => Promise<void>
): Promise<BotDeliverOutcome | null> {
  if (
    chat === null ||
    chat.sessionId === null ||
    botChatAgent(mercury, chat.botId) === 'claude' ||
    !(await launcher.holdsLostTurn?.(chat.sessionId))
  ) {
    return null
  }
  if (attempt !== undefined) {
    return { kind: 'refused', reason: HELD }
  }
  await defer()
  return { kind: 'deferred' }
}
