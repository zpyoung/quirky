import {
  MERCURY_SUPERVISOR_AGENT,
  type MercuryEngine,
  type MercuryProfileBlock
} from '../../shared/mercury-profiles'
import type { BotTrigger } from './bot-trigger-queue'
import type { MercuryDispatchOrigin } from '../mercury/mercury-dispatch-origins'

/** The structured agent a bot chat runs on: Claude, or the bot's Mercury profile's agent. */
export type BotChatAgent = 'claude' | typeof MERCURY_SUPERVISOR_AGENT

/**
 * A bot whose engine is Mercury runs work Quirky sends it only while its profile is ready and may
 * spend without you: a metering owner, your opt-in and a limit. What you type in its chats is
 * yours and needs none of that.
 */
export type BotMercuryPort = {
  engine(botId: string): MercuryEngine
  blocked(botId: string): MercuryProfileBlock | null
  /** Whether the bot's profile may spend without you: a metering owner, your opt-in, a limit. */
  unattendedReady?(botId: string): boolean
  refused(botId: string, reason: MercuryProfileBlock | 'unattended-unmetered'): void
}

export function botChatAgent(mercury: BotMercuryPort | undefined, botId: string): BotChatAgent {
  return mercury?.engine(botId) === 'mercury' ? MERCURY_SUPERVISOR_AGENT : 'claude'
}

/** Main's gate for a Mercury bot: a ready profile that may spend without you. A Claude bot, or a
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
    (mercury.unattendedReady?.(trigger.botId) ? null : 'unattended-unmetered')
  if (reason !== null) {
    mercury.refused(trigger.botId, reason)
    return false
  }
  return true
}

/** Why a bot's tidy-up can't run: a Mercury bot's would be an unmetered call, and it never runs on
 *  Claude in its place. */
export const BOT_TIDY_UP_MERCURY_BLOCK = 'mercury-unmetered'

export function mercuryBlocksToolFree(
  mercury: BotMercuryPort | undefined,
  botId: string
): typeof BOT_TIDY_UP_MERCURY_BLOCK | null {
  if (!mercury || mercury.engine(botId) !== 'mercury' || mercury.unattendedReady?.(botId)) {
    return null
  }
  mercury.refused(botId, 'unattended-unmetered')
  return BOT_TIDY_UP_MERCURY_BLOCK
}

/** Who a bot's delivery is from: always Quirky, metered against the bot's own limits. Even an
 *  owner-asked trigger may carry an answer the avatar gave under a rule, so it is never yours. */
export function botDispatchOrigin(trigger: BotTrigger): MercuryDispatchOrigin {
  return {
    kind: 'unattended',
    actor: `bot:${trigger.botId}`,
    reason: trigger.kind,
    assignmentId: trigger.assignment?.assignmentId ?? null,
    budgetRef: trigger.assignment?.budgetRef ?? null,
    attempt: trigger.assignment?.attempt ?? null
  }
}

export function botTidyUpOrigin(botId: string): MercuryDispatchOrigin {
  return {
    kind: 'unattended',
    actor: `bot:${botId}`,
    reason: 'tidy-up',
    assignmentId: null,
    budgetRef: null
  }
}

/** Whether you can start a bot's Home on Mercury yourself: its profile must be ready, metered or not. */
export function mercuryOwnerHomeStartable(
  mercury: BotMercuryPort | undefined,
  botId: string
): boolean {
  return mercury?.engine(botId) === 'mercury' && mercury.blocked(botId) === null
}

/** The seed of a Home you opened; it is sent as your turn, never as Quirky's work. */
export function ownerHomeTrigger(botId: string): BotTrigger {
  return {
    botId,
    kind: 'home',
    title: 'Home',
    askedBy: 'owner',
    text: '[Quirky: your owner opened your Home chat. Say in a line or two what you are working on, then end your turn.]'
  }
}
