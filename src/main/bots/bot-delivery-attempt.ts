import type { BotDeliveryReceipt } from '../../shared/bots/bot-delivery-types'
import type { BotChat } from '../../shared/bots/bot-types'

/** What one durable attempt lends a delivery: its host operation id and its dispatch marker. */
export type BotDeliveryAttempt = {
  /** The host operation id a send into an existing chat goes out under. */
  operationId: string
  /** Persists that this attempt may now reach `sessionId` under `clientMessageId` (null for a new
   *  chat's first prompt); false stops it before anything leaves. */
  dispatching(
    sessionId: string,
    clientMessageId: string | null,
    receiver: 'claude' | 'mercury'
  ): boolean
}

/** How one delivery went. Only `delivered` reached the agent; its wake is charged on acceptance. */
export type BotDeliverOutcome =
  | {
      kind: 'delivered'
      chat: BotChat
      sessionId: string
      /** The host operation id of the send, or null for the first prompt of a new chat. */
      clientMessageId: string | null
      /** Charges the wake and the item's rewake; the caller runs it once, on acceptance. */
      charge: () => void
    }
  /** No longer applies: the bot, item, channel or fence moved on. Nothing was sent. */
  | { kind: 'dropped'; reason: string }
  /** The bot can't run now, so it waits as a durable delivery. */
  | { kind: 'deferred' }
  /** Admission refused it before anything was sent. */
  | { kind: 'refused'; reason: string }

/** The profile's one-turn gate refused a send before it was submitted; nothing ran. */
export class BotTurnBusyError extends Error {
  constructor() {
    super('Another turn is running on this Mercury profile.')
  }
}

/** A launch failed before the host recorded the chat, in this process: nothing was sent. */
export class BotLaunchNotStartedError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause))
  }
}

/** What the host or Mercury can prove about one send. */
export type BotReceiptLookup =
  | { state: 'accepted'; receipt: BotDeliveryReceipt }
  /** Provably never admitted, so it may go again. */
  | { state: 'absent' }
  | { state: 'unknown' }
