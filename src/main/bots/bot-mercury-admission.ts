import {
  MERCURY_SUPERVISOR_AGENT,
  type MercuryEngine,
  type MercuryProfileBlock
} from '../../shared/mercury-profiles'
import type { BotTrigger } from './bot-trigger-queue'

/** The structured agent a bot chat runs on: Claude, or the bot's Mercury profile's agent. */
export type BotChatAgent = 'claude' | typeof MERCURY_SUPERVISOR_AGENT

/**
 * A bot whose engine is Mercury takes only the turns you start, from its Home, while its profile is
 * ready. Timers, pull requests, reviews, channels and the avatar wait until spending is metered.
 */
export type BotMercuryPort = {
  engine(botId: string): MercuryEngine
  blocked(botId: string): MercuryProfileBlock | null
  refused(botId: string, reason: MercuryProfileBlock | 'unattended-unmetered'): void
}

export function botChatAgent(mercury: BotMercuryPort | undefined, botId: string): BotChatAgent {
  return mercury?.engine(botId) === 'mercury' ? MERCURY_SUPERVISOR_AGENT : 'claude'
}

/** Main's gate for a Mercury bot: a ready profile, and a Home turn you started. A Claude bot, or a
 *  host with no Mercury profiles, is never refused here. */
export function mercuryAdmitsTrigger(
  mercury: BotMercuryPort | undefined,
  trigger: BotTrigger
): boolean {
  if (!mercury || mercury.engine(trigger.botId) !== 'mercury') {
    return true
  }
  const reason =
    mercury.blocked(trigger.botId) ??
    (trigger.kind === 'home' && trigger.askedBy === 'owner' ? null : 'unattended-unmetered')
  if (reason !== null) {
    mercury.refused(trigger.botId, reason)
    return false
  }
  return true
}
