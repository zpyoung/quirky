import { createHash } from 'node:crypto'
import {
  BOT_DELIVERY_SOURCES,
  BOT_DELIVERY_STATES,
  botDeliveryReceiptSchema,
  type BotDeliveryReceipt,
  type BotDeliverySource,
  type BotDeliveryState,
  type BotDeliveryView
} from '../../shared/bots/bot-delivery-types'
import { parseJson } from './bot-side-store'
import { botTriggerSchema, type BotTrigger } from './bot-trigger-queue'

const RETRY_BASE_MS = 30_000
const RETRY_MAX_MS = 15 * 60_000

export type BotDeliveryRow = {
  seq: number
  id: string
  botId: string
  occurrenceKey: string
  source: BotDeliverySource
  lane: string
  /** Null when the stored trigger no longer parses; such a row is never sent. */
  trigger: BotTrigger | null
  state: BotDeliveryState
  attempts: number
  epoch: number
  availableAt: number
  deadlineAt: number | null
  submissionId: string
  sessionId: string | null
  /** The host operation id the last attempt sent under; null for a new chat's first prompt. */
  operationId: string | null
  /** Who the last attempt went to, saved before it left, so its receipt is asked of the right
   *  record even when the host's own is gone. */
  receiver: 'claude' | 'mercury' | null
  leaseOwner: string | null
  leaseUntil: number | null
  receipt: BotDeliveryReceipt | null
  reason: string | null
  wakeCharged: boolean
  createdAt: number
  updatedAt: number
}

/** The chat a delivery goes to, so deliveries to one chat go in order and one at a time. */
export function botDeliveryLane(trigger: BotTrigger, occurrenceKey: string): string {
  if (trigger.chatId !== undefined) {
    return `chat:${trigger.chatId}`
  }
  if (trigger.channel !== undefined) {
    return `thread:${trigger.channel.bindingId}:${trigger.channel.threadId}`
  }
  if (trigger.itemId !== undefined) {
    return `item:${trigger.itemId}`
  }
  return trigger.kind === 'home' ? 'home' : `solo:${occurrenceKey}`
}

/** A capped exponential delay with a fixed per-row spread, so retries of many rows don't align. */
export function botDeliveryBackoff(id: string, attempts: number): number {
  const base = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1))
  const spread = createHash('sha256').update(`${id}:${attempts}`).digest().readUInt16BE(0) / 0xffff
  return Math.min(RETRY_MAX_MS, Math.round(base * (0.75 + spread / 2)))
}

export function readBotDeliveryRow(raw: unknown): BotDeliveryRow | null {
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const get = (key: string): unknown => Reflect.get(raw, key)
  const state = BOT_DELIVERY_STATES.find((value) => value === get('state'))
  const source = BOT_DELIVERY_SOURCES.find((value) => value === get('source'))
  if (state === undefined || source === undefined) {
    return null
  }
  const trigger = botTriggerSchema.safeParse(parseJson(get('trigger_json')))
  const receipt = botDeliveryReceiptSchema.safeParse(parseJson(get('receipt_json')))
  const num = (key: string): number => Number(get(key) ?? 0)
  const text = (key: string): string | null => {
    const value = get(key)
    return typeof value === 'string' ? value : null
  }
  return {
    seq: num('seq'),
    id: String(get('id')),
    botId: String(get('bot_id')),
    occurrenceKey: String(get('occurrence_key')),
    source,
    lane: String(get('lane')),
    trigger: trigger.success && trigger.data.botId === get('bot_id') ? trigger.data : null,
    state,
    attempts: num('attempts'),
    epoch: num('epoch'),
    availableAt: num('available_ms'),
    deadlineAt: get('deadline_ms') === null ? null : num('deadline_ms'),
    submissionId: String(get('submission_id')),
    sessionId: text('session_id'),
    operationId: text('operation_id'),
    receiver:
      get('receiver') === 'claude' ? 'claude' : get('receiver') === 'mercury' ? 'mercury' : null,
    leaseOwner: text('lease_owner'),
    leaseUntil: get('lease_until_ms') === null ? null : num('lease_until_ms'),
    receipt: receipt.success ? receipt.data : null,
    reason: text('error_code'),
    wakeCharged: num('wake_charged') === 1,
    createdAt: num('created_ms'),
    updatedAt: num('updated_ms')
  }
}

export function botDeliveryView(row: BotDeliveryRow): BotDeliveryView {
  const stopped = row.state === 'accepted' || row.state === 'cancelled' || row.state === 'dead'
  return {
    id: row.id,
    botId: row.botId,
    source: row.source,
    title: row.trigger?.title ?? 'Unreadable delivery',
    itemId: row.trigger?.itemId ?? null,
    state: row.state,
    attempts: row.attempts,
    availableAt: stopped || row.state === 'unknown' ? null : row.availableAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    reason: row.reason,
    receipt: row.receipt
  }
}
