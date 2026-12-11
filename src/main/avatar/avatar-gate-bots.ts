import { AsyncLocalStorage } from 'node:async_hooks'
import type { AvatarTarget } from '../../shared/avatar/avatar-types'
import type { BotSessionRole } from '../../shared/bots/bot-types'
import type { AvatarTurnContext } from './avatar-gate-contract'

export type BotGmailSendPlan = { recipient: string; details: string[]; send(): Promise<unknown> }

/**
 * The gate's session registry for bots, and what a bot's verbs run against. Only sessions the bot
 * runtime launched with a bot's tool profile are listed, so no other session gets a bot role.
 */
export type GateBotPort = {
  /** The bot and chat a session belongs to, or null when it isn't a live bot session. */
  roleOf(sessionId: string): BotSessionRole | null
  /** A paused or deleted bot runs nothing, so its calls are refused. */
  isRunnable(botId: string): boolean
  botName(botId: string): string
  /** Whether the bot started this target, so steering it needs no hold. */
  ownsTarget(botId: string, target: AvatarTarget): boolean
  touchTarget(botId: string, target: AvatarTarget): void
  recordWorker?(sessionId: string, hostId: string, params: unknown, result: unknown): void
  prepareGmailSend?(role: BotSessionRole & { sessionId: string }, id: string): BotGmailSendPlan
  /** Runs a `bot_*` verb once the gate passed it. */
  run(verb: string, args: unknown, role: BotSessionRole & { sessionId: string }): Promise<unknown>
}

/** Runs the avatar's own bot verbs (`bot_draft`, `bot_message`, `bot_list`) once the gate passed them. */
export type AvatarBotVerbPort = {
  run(
    verb: string,
    args: unknown,
    context: { sessionId: string; turn: AvatarTurnContext | null }
  ): Promise<unknown>
}

const botCaller = new AsyncLocalStorage<string>()

/** Runs `body` as a call from this bot chat session, so its RPC calls carry that session id. */
export function runAsBotSession<T>(sessionId: string, body: () => Promise<T>): Promise<T> {
  return botCaller.run(sessionId, body)
}

/** The bot chat session whose verb call is running, or null outside one. */
export function currentBotSession(): string | null {
  return botCaller.getStore() ?? null
}
