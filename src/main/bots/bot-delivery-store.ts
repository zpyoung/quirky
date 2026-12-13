import { createHash, randomUUID } from 'node:crypto'
import {
  BOT_DELIVERY_MAX_ATTEMPTS,
  BOT_DELIVERY_SOURCES,
  BOT_DELIVERY_STATES,
  botDeliveryReceiptSchema,
  type BotDeliveryReceipt,
  type BotDeliverySource,
  type BotDeliveryState,
  type BotDeliveryView
} from '../../shared/bots/bot-delivery-types'
import { createTimeOrderedId } from '../time-ordered-id'
import type { BotDatabase } from './bot-database'
import { parseJson } from './bot-side-store'
import { botTriggerSchema, type BotTrigger } from './bot-trigger-queue'

/** Deliveries a bot may hold waiting; past that, new work is turned away with a note. */
export const BOT_DELIVERY_PENDING_MAX = 50
const RETRY_BASE_MS = 30_000
const RETRY_MAX_MS = 15 * 60_000
const WAITING_STATES = ['ready', 'retry'] as const
const OPEN_STATES = ['ready', 'retry', 'leased', 'dispatching', 'unknown', 'dead'] as const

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
  leaseOwner: string | null
  leaseUntil: number | null
  receipt: BotDeliveryReceipt | null
  reason: string | null
  wakeCharged: boolean
  createdAt: number
  updatedAt: number
}

export type BotDeliveryIntake = {
  botId: string
  occurrenceKey: string
  source: BotDeliverySource
  trigger: BotTrigger
  availableAt?: number
  deadlineAt?: number | null
}

export type BotDeliveryIntakeResult = 'admitted' | 'duplicate' | 'stale' | 'full'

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

function inList(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(', ')
}

function readRow(raw: unknown): BotDeliveryRow | null {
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

/**
 * Bot deliveries in `bots.db`: one row per occurrence, taken in together with the change that
 * produced it, and moved through its states only by guarded writes, so a stale attempt can never
 * settle a newer one and a receipt is never lost or applied twice.
 */
export class BotDeliveryStore {
  constructor(
    private readonly database: BotDatabase,
    private readonly now: () => number = Date.now
  ) {}

  /**
   * Takes in one occurrence. `commitSource` makes the change that produced it, such as settling a
   * wait or advancing a schedule, in the same write; it returns false, having written nothing, when
   * that source moved on. A duplicate occurrence changes nothing.
   */
  intake(input: BotDeliveryIntake, commitSource?: () => boolean): BotDeliveryIntakeResult {
    return this.database.write((db) => {
      if (
        db
          .prepare('SELECT 1 FROM bot_deliveries WHERE bot_id = ? AND occurrence_key = ?')
          .get(input.botId, input.occurrenceKey) !== undefined
      ) {
        return 'duplicate'
      }
      if (this.pendingCount(input.botId) >= BOT_DELIVERY_PENDING_MAX) {
        return 'full'
      }
      if (commitSource !== undefined && !commitSource()) {
        return 'stale'
      }
      const at = this.now()
      db.prepare(
        `INSERT INTO bot_deliveries (id, bot_id, occurrence_key, source, lane, trigger_json, state,
           available_ms, deadline_ms, submission_id, created_ms, updated_ms)
         VALUES (?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?)`
      ).run(
        createTimeOrderedId('bdel_', at),
        input.botId,
        input.occurrenceKey,
        input.source,
        botDeliveryLane(input.trigger, input.occurrenceKey),
        JSON.stringify(input.trigger),
        input.availableAt ?? at,
        input.deadlineAt ?? null,
        `bdlv_${randomUUID()}`,
        at,
        at
      )
      return 'admitted'
    })
  }

  get(id: string): BotDeliveryRow | null {
    return readRow(
      this.database.connection().prepare('SELECT * FROM bot_deliveries WHERE id = ?').get(id)
    )
  }

  pendingCount(botId: string): number {
    const row = this.database
      .connection()
      .prepare(
        `SELECT count(*) AS n FROM bot_deliveries
         WHERE bot_id = ? AND state IN (${inList(WAITING_STATES)})`
      )
      .get(botId)
    return Number(row === undefined ? 0 : Reflect.get(row, 'n'))
  }

  /** Bots with a delivery waiting, so the drain can rotate through them. */
  botsWithWaiting(): string[] {
    return this.database
      .connection()
      .prepare(
        `SELECT DISTINCT bot_id FROM bot_deliveries WHERE state IN (${inList(WAITING_STATES)})
         ORDER BY bot_id`
      )
      .all()
      .map((row) => String(Reflect.get(Object(row), 'bot_id')))
  }

  /**
   * The bot's next delivery the drain may try now: the oldest waiting one at the head of a chat
   * no other delivery holds, so one chat's turns stay in order and a held chat never blocks another.
   */
  nextReady(botId: string, now: number): BotDeliveryRow | null {
    return readRow(
      this.database
        .connection()
        .prepare(
          `SELECT d.* FROM bot_deliveries AS d
           WHERE d.bot_id = ? AND d.state IN (${inList(WAITING_STATES)}) AND d.available_ms <= ?
             AND NOT EXISTS (
               SELECT 1 FROM bot_deliveries AS o
               WHERE o.bot_id = d.bot_id AND o.lane = d.lane AND o.seq <> d.seq
                 AND (o.state IN ('leased', 'dispatching', 'unknown')
                   OR (o.state IN (${inList(WAITING_STATES)}) AND o.seq < d.seq)))
           ORDER BY d.seq LIMIT 1`
        )
        .get(botId, now)
    )
  }

  /** Whether a schedule run of this bot is still on its way, so a later one coalesces into it. */
  hasWaitingSchedule(botId: string): boolean {
    return (
      this.database
        .connection()
        .prepare(
          `SELECT 1 FROM bot_deliveries WHERE bot_id = ? AND source = 'schedule'
             AND state IN ('ready', 'retry', 'leased', 'dispatching')`
        )
        .get(botId) !== undefined
    )
  }

  /** When the bot's next waiting delivery may be tried, or null when none waits. */
  nextAvailableAt(botId: string): number | null {
    const row = this.database
      .connection()
      .prepare(
        `SELECT min(available_ms) AS at FROM bot_deliveries
         WHERE bot_id = ? AND state IN (${inList(WAITING_STATES)})`
      )
      .get(botId)
    const at = row === undefined ? null : Reflect.get(row, 'at')
    return typeof at === 'number' ? at : null
  }

  /** Every open row of a bot, newest first, for its settings and for recovery. */
  list(botId: string, states: readonly BotDeliveryState[] = OPEN_STATES): BotDeliveryRow[] {
    return this.database
      .connection()
      .prepare(
        `SELECT * FROM bot_deliveries WHERE bot_id = ? AND state IN (${inList(states)})
         ORDER BY seq DESC LIMIT 200`
      )
      .all(botId)
      .flatMap((raw) => {
        const row = readRow(raw)
        return row === null ? [] : [row]
      })
  }

  /** Rows whose lease is gone: claimed by another process, or held past its time. */
  stale(owner: string, now: number): BotDeliveryRow[] {
    return this.database
      .connection()
      .prepare(
        `SELECT * FROM bot_deliveries WHERE state IN ('leased', 'dispatching')
           AND (lease_owner <> ? OR lease_until_ms < ?) ORDER BY seq`
      )
      .all(owner, now)
      .flatMap((raw) => {
        const row = readRow(raw)
        return row === null ? [] : [row]
      })
  }

  /** Unknown rows with a session to ask, oldest reconciliation first. */
  unknownToReconcile(limit: number): BotDeliveryRow[] {
    return this.database
      .connection()
      .prepare(
        `SELECT * FROM bot_deliveries WHERE state = 'unknown' AND session_id IS NOT NULL
         ORDER BY updated_ms, seq LIMIT ?`
      )
      .all(limit)
      .flatMap((raw) => {
        const row = readRow(raw)
        return row === null ? [] : [row]
      })
  }

  /** Claims a waiting row for one attempt; false when another claim or change won. */
  claim(row: BotDeliveryRow, owner: string, leaseMs: number): BotDeliveryRow | null {
    const at = this.now()
    return this.database.write((db) => {
      const changed = db
        .prepare(
          `UPDATE bot_deliveries SET state = 'leased', epoch = epoch + 1, lease_owner = ?,
             lease_until_ms = ?, updated_ms = ?
           WHERE id = ? AND epoch = ? AND state IN (${inList(WAITING_STATES)})`
        )
        .run(owner, at + leaseMs, at, row.id, row.epoch).changes
      return changed === 1 ? this.get(row.id) : null
    })
  }

  /** Marks the moment an attempt may reach the agent, naming the session and operation. */
  dispatching(row: BotDeliveryRow, sessionId: string, operationId: string | null): boolean {
    return (
      this.database.write((db) =>
        db
          .prepare(
            `UPDATE bot_deliveries SET state = 'dispatching', session_id = ?, operation_id = ?,
               attempts = CASE WHEN state = 'leased' THEN attempts + 1 ELSE attempts END,
               updated_ms = ?
             WHERE id = ? AND epoch = ? AND state IN ('leased', 'dispatching')`
          )
          .run(sessionId, operationId, this.now(), row.id, row.epoch)
      ).changes === 1
    )
  }

  /**
   * Records the receipt and charges the wake in one write. Only the attempt that holds the row, or
   * a late proof for an unknown one, may settle it; a charged row is never charged again.
   */
  accept(row: BotDeliveryRow, receipt: BotDeliveryReceipt, charge: () => void): boolean {
    return this.database.write((db) => {
      const current = this.get(row.id)
      if (
        current === null ||
        current.epoch !== row.epoch ||
        (current.state !== 'dispatching' && current.state !== 'unknown')
      ) {
        return false
      }
      db.prepare(
        `UPDATE bot_deliveries SET state = 'accepted', receipt_json = ?, error_code = NULL,
           lease_owner = NULL, lease_until_ms = NULL, wake_charged = 1, updated_ms = ?
         WHERE id = ?`
      ).run(JSON.stringify(receipt), this.now(), row.id)
      if (!current.wakeCharged) {
        charge()
      }
      return true
    })
  }

  /**
   * An attempt that provably never reached the agent: it waits its backoff, or stops and asks you
   * once its attempts are spent or its deadline passed.
   */
  fail(row: BotDeliveryRow, reason: string): BotDeliveryState | null {
    const at = this.now()
    return this.database.write((db) => {
      const current = this.get(row.id)
      if (
        current === null ||
        current.epoch !== row.epoch ||
        !['leased', 'dispatching', 'unknown'].includes(current.state)
      ) {
        return null
      }
      const attempts = current.state === 'leased' ? current.attempts + 1 : current.attempts
      const exhausted =
        attempts >= BOT_DELIVERY_MAX_ATTEMPTS ||
        (current.deadlineAt !== null && current.deadlineAt <= at)
      const state: BotDeliveryState = exhausted ? 'dead' : 'retry'
      db.prepare(
        `UPDATE bot_deliveries SET state = ?, attempts = ?, available_ms = ?, error_code = ?,
           lease_owner = NULL, lease_until_ms = NULL, updated_ms = ?
         WHERE id = ?`
      ).run(state, attempts, at + botDeliveryBackoff(row.id, attempts), reason, at, row.id)
      return state
    })
  }

  /** Back to waiting without spending an attempt: a refusal before anything was sent. */
  defer(row: BotDeliveryRow, reason: string, until: number): boolean {
    return (
      this.database.write((db) =>
        db
          .prepare(
            `UPDATE bot_deliveries SET state = CASE WHEN state = 'leased' THEN 'retry' ELSE state END,
               available_ms = ?, error_code = ?, lease_owner = NULL, lease_until_ms = NULL,
               updated_ms = ?
             WHERE id = ? AND epoch = ? AND state IN ('leased', 'ready', 'retry')`
          )
          .run(until, reason, this.now(), row.id, row.epoch)
      ).changes === 1
    )
  }

  /** Something an attempt might have done that nothing proves: held for reconciliation. */
  markUnknown(row: BotDeliveryRow, reason: string): boolean {
    return (
      this.database.write((db) =>
        db
          .prepare(
            `UPDATE bot_deliveries SET state = 'unknown', error_code = ?, lease_owner = NULL,
               lease_until_ms = NULL, updated_ms = ?
             WHERE id = ? AND epoch = ? AND state IN ('dispatching', 'unknown')`
          )
          .run(reason, this.now(), row.id, row.epoch)
      ).changes === 1
    )
  }

  /** Stops a delivery that no longer applies, such as one for a deleted bot or a closed item. */
  drop(row: BotDeliveryRow, reason: string): boolean {
    return (
      this.database.write((db) =>
        db
          .prepare(
            `UPDATE bot_deliveries SET state = 'cancelled', error_code = ?, lease_owner = NULL,
               lease_until_ms = NULL, updated_ms = ?
             WHERE id = ? AND epoch = ? AND state NOT IN ('accepted', 'cancelled')`
          )
          .run(reason, this.now(), row.id, row.epoch)
      ).changes === 1
    )
  }

  /** A waiting row whose trigger can't be read: it stops, and stays for you to see. */
  quarantine(row: BotDeliveryRow): boolean {
    return (
      this.database.write((db) =>
        db
          .prepare(
            `UPDATE bot_deliveries SET state = 'dead', error_code = 'malformed', updated_ms = ?
             WHERE id = ? AND epoch = ? AND state IN (${inList(WAITING_STATES)})`
          )
          .run(this.now(), row.id, row.epoch)
      ).changes === 1
    )
  }

  /** Your retry of a stopped delivery. A dead one never reached the agent, so it keeps its
   *  effect key; an unknown one might have, so sending it again is a new effect you chose. */
  ownerRetry(id: string): boolean {
    const at = this.now()
    return (
      this.database.write((db) =>
        db
          .prepare(
            `UPDATE bot_deliveries SET state = 'ready', attempts = 0, epoch = epoch + 1,
               available_ms = ?, error_code = NULL, updated_ms = ?,
               submission_id = CASE WHEN state = 'unknown' THEN ? ELSE submission_id END,
               session_id = NULL, operation_id = NULL
             WHERE id = ? AND state IN ('dead', 'unknown')`
          )
          .run(at, at, `bdlv_${randomUUID()}`, id)
      ).changes === 1
    )
  }

  /** You checked an unknown delivery's chat and it ran: it settles once, charged once. */
  ownerConfirm(id: string, charge: () => void): boolean {
    const row = this.get(id)
    return row !== null && row.state === 'unknown' && this.accept(row, { kind: 'owner' }, charge)
  }

  /** Your discard: nothing more is sent, and what is known about it stays readable. */
  ownerDiscard(id: string): boolean {
    return (
      this.database.write((db) =>
        db
          .prepare(
            `UPDATE bot_deliveries SET state = 'cancelled', error_code = 'discarded',
               epoch = epoch + 1, updated_ms = ?
             WHERE id = ? AND state IN ('ready', 'retry', 'dead', 'unknown')`
          )
          .run(this.now(), id)
      ).changes === 1
    )
  }

  /** Cancels a bot's deliveries that never left, for a delete or a removed channel binding. */
  cancelWaiting(botId: string, reason: string, matches: (row: BotDeliveryRow) => boolean): void {
    this.database.write((db) => {
      for (const row of this.list(botId, WAITING_STATES)) {
        if (matches(row)) {
          db.prepare(
            `UPDATE bot_deliveries SET state = 'cancelled', error_code = ?, epoch = epoch + 1,
               updated_ms = ? WHERE id = ? AND epoch = ?`
          ).run(reason, this.now(), row.id, row.epoch)
        }
      }
    })
  }
}
