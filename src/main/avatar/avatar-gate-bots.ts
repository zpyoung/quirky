import { AsyncLocalStorage } from 'node:async_hooks'
import type { AgentMessageSource } from '../../shared/agent-session-message-source'
import type { AvatarTarget } from '../../shared/avatar/avatar-types'
import type { BotItem, BotItemActivityKind, BotSessionRole } from '../../shared/bots/bot-types'
import type { BotPRMergeDeps } from '../bots/pr/bot-pr-merge'
import type { ResolvedBotPR } from '../bots/pr/bot-pr-resolve'
import type { BotOwner } from '../bots/pr/bot-session-access'
import type { AvatarTurnContext } from './avatar-gate-contract'

export type BotGmailSendPlan = { recipient: string; details: string[]; send(): Promise<unknown> }

/**
 * What the gate's PR verbs read and record for a bot. Every PR is resolved here from a reference
 * the bot names, so a bot never names a session, terminal or worktree itself.
 */
export type GateBotPRPort = BotPRMergeDeps & {
  resolve(ref: string): Promise<ResolvedBotPR | null>
  viewerLogin(): Promise<string | null>
  owner(pr: ResolvedBotPR): Promise<BotOwner | null>
  /** The calling bot's open item, or null when the item isn't one it may use. */
  openItem(role: BotSessionRole, itemId: string): BotItem | null
  activity(itemId: string, kind: BotItemActivityKind, text: string): void
  lastSessionMessage(targetKey: string): { botId: string; at: number } | null
  recordSessionMessage(targetKey: string, botId: string, at: number): void
  /** Who the bot's messages come from, so the owning chat shows the bot rather than the avatar. */
  botSource(role: BotSessionRole & { sessionId: string }): AgentMessageSource
}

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
  /** `launchProof` is the secret a paired host bound the launch to, null when it bound none. */
  recordWorker?(
    sessionId: string,
    hostId: string,
    params: unknown,
    result: unknown,
    launchProof: string | null
  ): void
  prepareGmailSend?(role: BotSessionRole & { sessionId: string }, id: string): BotGmailSendPlan
  /** The PR and owning-session verbs; absent on a host without them, which refuses those verbs. */
  prs?: GateBotPRPort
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
