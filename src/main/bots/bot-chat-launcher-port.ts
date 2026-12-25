import type { BotDefinition } from '../../shared/bots/bot-types'
import type { MercuryDispatchOrigin } from '../mercury/mercury-dispatch-origins'
import type { BotReceiptLookup } from './bot-delivery-attempt'
import type { BotHome } from './bot-home'
import type { BotChatAgent } from './bot-mercury-admission'

/** How bot chats are made and reached; startup wires it to the host chat launch and turn send. */
export type BotChatLauncher = {
  ensureHome(bot: BotDefinition): Promise<BotHome>
  mintSessionId(agent?: BotChatAgent): string
  launch(args: {
    home: BotHome
    sessionId: string
    prompt: string
    model: string | null
    title: string
    beforePrompt?: () => void
    agent?: BotChatAgent
    /** The host operation id a Mercury chat's first prompt goes out under. */
    operationId?: string
    /** Who the first prompt is from; a Mercury chat refuses a prompt without one. */
    origin?: MercuryDispatchOrigin
  }): Promise<{ tabId: string | null }>
  /** A host turn into a running or idle chat, queued behind its current turn. A retry under the
   *  same `operationId` is answered from the host's record instead of being sent again. */
  send(
    sessionId: string,
    text: string,
    beforeRun?: () => void,
    operationId?: string,
    origin?: MercuryDispatchOrigin
  ): Promise<boolean>
  /** What the host, and Mercury for a Mercury chat, can prove about one send; null asks about the
   *  chat's first prompt. Absent, every interrupted send is held as unknown. */
  receipt?(
    sessionId: string,
    clientMessageId: string | null,
    receiver: 'claude' | 'mercury'
  ): Promise<BotReceiptLookup>
  /** Whether a Mercury chat holds a turn whose outcome was lost: it refuses every send until your
   *  next message there settles it, so the chat must stay the bot's current one. */
  holdsLostTurn?(sessionId: string): Promise<boolean>
  close(sessionId: string): Promise<void>
  /** Commits retirement only while the native chat cannot have a live or queued turn. */
  retireIdle(sessionId: string, retire: () => boolean): Promise<void>
  /** The text of the chat's newest assistant message, or null. */
  lastReply(sessionId: string): Promise<string | null>
  /** Whether a chat was ever launched under this session id; throws when that cannot be told. */
  sessionExists?(sessionId: string): Promise<boolean>
}
