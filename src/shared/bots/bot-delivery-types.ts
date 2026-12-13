import { z } from 'zod'

/**
 * A bot delivery's lifecycle. `ready` and `retry` wait for the drain; `leased` is claimed but never
 * sent; `dispatching` may have reached the agent; `unknown` might have run and is never resent on
 * its own; `accepted` holds a receipt; `dead` and `cancelled` stop automatic delivery.
 */
export const BOT_DELIVERY_STATES = [
  'ready',
  'retry',
  'leased',
  'dispatching',
  'accepted',
  'unknown',
  'dead',
  'cancelled'
] as const
export type BotDeliveryState = (typeof BOT_DELIVERY_STATES)[number]

export const BOT_DELIVERY_SOURCES = [
  'schedule',
  'wait',
  'reminder',
  'check-back',
  'channel',
  'deferred',
  'legacy'
] as const
export type BotDeliverySource = (typeof BOT_DELIVERY_SOURCES)[number]

/** What proved a delivery was taken: the host's journal, Mercury's admission, or your word. */
export const botDeliveryReceiptSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('host'), clientMessageId: z.string().nullable() }),
  z.object({
    kind: z.literal('mercury'),
    clientMessageId: z.string().nullable(),
    admissionId: z.string(),
    executionGeneration: z.number().int().min(0),
    authorityEpoch: z.number().int().min(0)
  }),
  z.object({ kind: z.literal('owner') })
])
export type BotDeliveryReceipt = z.infer<typeof botDeliveryReceiptSchema>

/** One delivery as the bot's settings show it; no trigger text, which may hold an outsider's words. */
export type BotDeliveryView = {
  id: string
  botId: string
  source: BotDeliverySource
  title: string
  itemId: string | null
  state: BotDeliveryState
  attempts: number
  /** When the drain may next try it; null once it stopped for good. */
  availableAt: number | null
  createdAt: number
  updatedAt: number
  /** Why it is waiting, failed or unknown: a refusal code or the last error. */
  reason: string | null
  receipt: BotDeliveryReceipt | null
}

/** Automatic attempts before a delivery stops and asks you. */
export const BOT_DELIVERY_MAX_ATTEMPTS = 5

/**
 * The host operation id of one attempt. Each attempt gets its own so a refused one is never
 * replayed, and all share the delivery's submission id so Mercury sees one effect.
 */
export function botDeliveryOperationId(submissionId: string, attempt: number): string {
  return `${submissionId}~${attempt}`
}

/** The effect key an attempt's operation id carries, or the id itself when it has none. */
export function botDeliveryEffectKey(clientMessageId: string): string {
  const at = clientMessageId.lastIndexOf('~')
  return at > 0 ? clientMessageId.slice(0, at) : clientMessageId
}
