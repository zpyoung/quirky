import { randomUUID } from 'node:crypto'
import type { BotDeliveryReceipt } from '../../shared/bots/bot-delivery-types'
import { botDeliveryOperationId } from './bot-delivery-ids'
import {
  BotLaunchNotStartedError,
  BotTurnBusyError,
  type BotDeliverOutcome,
  type BotDeliveryAttempt,
  type BotReceiptLookup
} from './bot-delivery-attempt'
import type { BotDeliveryRow } from './bot-delivery-rows'
import type { BotAdmissionContext, BotDeliveryStore } from './bot-delivery-store'
import type { BotTrigger } from './bot-trigger-queue'

/** How long one attempt may hold the drain before it moves on and leaves the attempt unknown. */
export const BOT_DELIVERY_TURN_TIMEOUT_MS = 90_000
/** Outlasts the turn timeout, so a lease only expires when its process is gone or asleep. */
export const BOT_DELIVERY_LEASE_MS = 120_000
/** How soon a refused delivery asks admission again; the refusal costs no attempt. */
export const BOT_DELIVERY_REFUSAL_RECHECK_MS = 15 * 60_000
const RECONCILE_PER_PASS = 5
/** How long one receipt lookup may take before the delivery stays unknown for a later pass. */
export const BOT_DELIVERY_RECEIPT_TIMEOUT_MS = 15_000
const CURSOR_KEY = 'delivery-cursor'
const REFUSED_PREFIX = 'refused:'

/**
 * A spending gate a delivery passes before it is sent: `reserve` may refuse, `commit` runs in the
 * receipt's write and `release` when nothing ran. Absent, nothing is metered here.
 */
export type BotDeliveryBudget = {
  reserve(row: BotDeliveryRow): { ok: true } | { ok: false; reason: string; retryAt?: number }
  /** Binds the hold to what was admitted; it charges nothing, since cost is metered per request. */
  commit(admission: BotAdmissionContext): void
  /** Frees the hold of a delivery that provably sent nothing; keyed by `row.id` and idempotent. */
  release(row: BotDeliveryRow): void
}

/** What the drain needs of the bot runtime. */
export type BotDeliveryRuntime = {
  readonly deliveries: BotDeliveryStore
  isRunnable(botId: string): boolean
  admits(trigger: BotTrigger, notify: boolean): { ok: true } | { ok: false; reason: string }
  /** Whether the trigger would spend unattended on a metered engine: without a budget it waits. */
  meteringRequired(trigger: BotTrigger): boolean
  deliverAttempt(trigger: BotTrigger, attempt: BotDeliveryAttempt): Promise<BotDeliverOutcome>
  /** What the host can prove about a send, or null when it can't be asked. */
  receipt(
    sessionId: string,
    clientMessageId: string | null,
    receiver: 'claude' | 'mercury'
  ): Promise<BotReceiptLookup> | null
  /** Charges the wake of a delivery a receipt proved after its attempt was lost. */
  chargeRecovered(row: BotDeliveryRow): void
  readonly store: {
    getSetting(key: string): unknown
    setSetting(key: string, value: unknown): void
  }
}

export type BotDeliveryDrainDeps = {
  runtime: BotDeliveryRuntime
  budget?: BotDeliveryBudget
  now?: () => number
  turnTimeoutMs?: number
  receiptTimeoutMs?: number
  warn?: (message: string, fields?: Record<string, unknown>) => void
}

/** Resolves when `work` settles or `ms` passes, whichever is first; it never rejects. */
export function settleWithin(work: Promise<unknown>, ms: number): Promise<'settled' | 'timeout'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), ms)
    timer.unref?.()
    void work.then(
      () => {
        clearTimeout(timer)
        resolve('settled')
      },
      () => {
        clearTimeout(timer)
        resolve('settled')
      }
    )
  })
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Sends durable deliveries a few at a time and fairly: each round takes at most one per bot,
 * starting after the last bot served on the previous pass, and a bot whose attempt stalls or fails only
 * holds itself. A refusal before sending waits without spending an attempt or a wake. Whatever an
 * interrupted attempt might have done is settled from receipts, never by sending again.
 */
export class BotDeliveryDrain {
  /** This process's lease owner; a lease held under any other is from a process that is gone. */
  readonly owner = `drain_${randomUUID()}`
  private readonly inflight = new Set<string>()
  private recovering: Promise<void> | null = null

  constructor(private readonly deps: BotDeliveryDrainDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private warn(message: string, fields?: Record<string, unknown>): void {
    ;(this.deps.warn ?? ((text, extra) => console.warn(`[bots] ${text}`, extra ?? {})))(
      message,
      fields
    )
  }

  private get store(): BotDeliveryStore {
    return this.deps.runtime.deliveries
  }

  /** Whether an attempt for this bot is still running, perhaps past its timeout. */
  isInflight(botId: string): boolean {
    return this.inflight.has(botId)
  }

  /**
   * Settles what an earlier process, or this one before a sleep, left mid-attempt: a claim that
   * never sent goes back to wait, and a send that may have left is asked about by its receipt.
   * Then a few unknown deliveries are asked again, since a late receipt can still prove them.
   */
  recover(): Promise<void> {
    // one recovery at a time, so a slow one is never joined by the next pass's
    this.recovering ??= this.recoverOnce().finally(() => {
      this.recovering = null
    })
    return this.recovering
  }

  private async recoverOnce(): Promise<void> {
    // a bot whose receipt stalls is passed over for the rest of the pass
    const stalled = new Set<string>()
    const settle = async (row: BotDeliveryRow): Promise<void> => {
      if (this.inflight.has(row.botId) || stalled.has(row.botId)) {
        return
      }
      if (row.state === 'leased') {
        this.deps.budget?.release(row)
        this.store.fail(row, 'interrupted')
      } else if ((await this.reconcile(row)) === 'timeout') {
        stalled.add(row.botId)
      }
    }
    for (const row of this.store.stale(this.now(), RECONCILE_PER_PASS * 2)) {
      await settle(row)
    }
    for (const row of this.store.unknownToReconcile(RECONCILE_PER_PASS)) {
      await settle(row)
    }
  }

  /** Up to `budget` attempts, one per bot per round; returns how many went out. */
  async run(budget: number): Promise<number> {
    const bots = this.rotation()
    let left = budget
    let last: string | null = null
    while (left > 0) {
      const picked: BotDeliveryRow[] = []
      for (const botId of bots) {
        if (picked.length >= left) {
          break
        }
        const row = this.pick(botId)
        if (row !== null) {
          picked.push(row)
        }
      }
      if (picked.length === 0) {
        break
      }
      last = picked.at(-1)?.botId ?? last
      left -= picked.length
      await Promise.all(picked.map((row) => this.attempt(row)))
    }
    if (last !== null) {
      this.deps.runtime.store.setSetting(CURSOR_KEY, last)
    }
    return budget - left
  }

  /** Up to `limit` of one bot's deliveries, oldest first; returns how many were tried. */
  async runBot(botId: string, limit: number): Promise<number> {
    let tried = 0
    while (tried < limit) {
      const row = this.pick(botId)
      if (row === null) {
        break
      }
      tried += 1
      await this.attempt(row)
    }
    return tried
  }

  /** Bots with waiting work, starting after the last one served on the previous pass. */
  private rotation(): string[] {
    const bots = this.store.botsWithWaiting()
    const cursor = this.deps.runtime.store.getSetting(CURSOR_KEY)
    const at = typeof cursor === 'string' ? bots.findIndex((botId) => botId > cursor) : -1
    return at <= 0 ? bots : [...bots.slice(at), ...bots.slice(0, at)]
  }

  /** The bot's next sendable delivery after admission; a refused one waits and is skipped. */
  private pick(botId: string): BotDeliveryRow | null {
    const { runtime } = this.deps
    while (!this.inflight.has(botId) && runtime.isRunnable(botId)) {
      const row = this.store.nextReady(botId, this.now())
      if (row === null) {
        return null
      }
      if (row.trigger === null) {
        this.store.quarantine(row)
        continue
      }
      const quiet = runtime.admits(row.trigger, false)
      if (quiet.ok) {
        return row
      }
      const reason = `${REFUSED_PREFIX}${quiet.reason}`
      if (row.reason !== reason) {
        runtime.admits(row.trigger, true)
      }
      this.store.defer(row, reason, this.now() + BOT_DELIVERY_REFUSAL_RECHECK_MS)
    }
    return null
  }

  private async attempt(waiting: BotDeliveryRow): Promise<void> {
    const row = this.store.claim(waiting, this.owner, BOT_DELIVERY_LEASE_MS)
    const trigger = row?.trigger
    if (row === null || trigger == null) {
      return
    }
    const budget = this.deps.budget
    // fail closed: unattended metered work with no budget to hold it never goes out
    const reserved: ReturnType<BotDeliveryBudget['reserve']> = budget
      ? budget.reserve(row)
      : this.deps.runtime.meteringRequired(trigger)
        ? ({ ok: false, reason: 'unmetered' } as const)
        : ({ ok: true } as const)
    if (!reserved.ok) {
      this.store.defer(
        row,
        `${REFUSED_PREFIX}${reserved.reason}`,
        reserved.retryAt ?? this.now() + BOT_DELIVERY_REFUSAL_RECHECK_MS
      )
      return
    }
    this.inflight.add(row.botId)
    const work = this.deps.runtime
      .deliverAttempt(trigger, {
        operationId: botDeliveryOperationId(row.submissionId, this.now()),
        dispatching: (sessionId, clientMessageId, receiver) =>
          this.store.dispatching(row, sessionId, clientMessageId, receiver)
      })
      .then(
        (outcome) => this.settle(row, outcome),
        (error: unknown) => this.failed(row, error)
      )
      .catch((error: unknown) =>
        this.warn('a bot delivery could not be recorded', { id: row.id, error: errorText(error) })
      )
      .finally(() => this.inflight.delete(row.botId))
    if (
      (await settleWithin(work, this.deps.turnTimeoutMs ?? BOT_DELIVERY_TURN_TIMEOUT_MS)) ===
      'timeout'
    ) {
      this.timedOut(row)
    }
  }

  /** The drain moves on; what the stalled attempt did is settled when it ends or by receipt. */
  private timedOut(row: BotDeliveryRow): void {
    const current = this.store.get(row.id)
    if (current?.epoch !== row.epoch) {
      return
    }
    this.warn('a bot delivery stalled; it is held until its outcome is known', {
      botId: row.botId,
      id: row.id
    })
    if (current.state === 'dispatching') {
      this.store.markUnknown(current, 'timed-out')
    } else if (current.state === 'leased') {
      this.deps.budget?.release(current)
      this.store.fail(current, 'timed-out')
    }
  }

  private async settle(row: BotDeliveryRow, outcome: BotDeliverOutcome): Promise<void> {
    const current = this.store.get(row.id)
    const holds =
      current?.epoch === row.epoch &&
      (current.state === 'leased' || current.state === 'dispatching')
    if (outcome.kind !== 'delivered' && !holds) {
      // a stalled attempt that ended after the row moved on settles nothing
      return
    }
    switch (outcome.kind) {
      case 'delivered': {
        const receiver = this.store.get(row.id)?.receiver ?? null
        const proof = await this.lookup(outcome.sessionId, outcome.clientMessageId, receiver, true)
        if (proof.state === 'accepted') {
          this.accept(row, proof.receipt, outcome.charge)
        } else {
          this.store.markUnknown(row, proof.state === 'absent' ? 'no-receipt' : 'unconfirmed')
        }
        return
      }
      case 'dropped':
        this.deps.budget?.release(row)
        this.store.drop(row, outcome.reason)
        return
      case 'deferred':
        this.deps.budget?.release(row)
        this.store.refuse(row, 'paused', this.now())
        return
      case 'refused':
        this.deps.budget?.release(row)
        this.store.refuse(
          row,
          `${REFUSED_PREFIX}${outcome.reason}`,
          this.now() + BOT_DELIVERY_REFUSAL_RECHECK_MS
        )
    }
  }

  /** A launch or send threw. Before dispatch nothing left; after it, only a receipt can tell. */
  private async failed(row: BotDeliveryRow, error: unknown): Promise<void> {
    const current = this.store.get(row.id)
    if (current === null || current.epoch !== row.epoch) {
      return
    }
    if (error instanceof BotTurnBusyError && current.state !== 'unknown') {
      this.deps.budget?.release(row)
      this.store.refuse(current, `${REFUSED_PREFIX}mercury-turn-busy`, this.now() + 60_000)
      return
    }
    this.warn('a bot delivery failed', { botId: row.botId, error: errorText(error) })
    if (
      current.state === 'leased' ||
      (error instanceof BotLaunchNotStartedError && current.state === 'dispatching')
    ) {
      this.deps.budget?.release(row)
      this.store.fail(current, errorText(error).slice(0, 200))
      return
    }
    await this.reconcile(current, errorText(error).slice(0, 200))
  }

  /** Settles a delivery that may have been sent from what its receipt proves; nothing is resent.
   *  `timeout` when the lookup stalled and the delivery stays unknown. */
  private async reconcile(row: BotDeliveryRow, failure?: string): Promise<'settled' | 'timeout'> {
    if (row.sessionId === null) {
      this.store.fail(row, failure ?? 'interrupted')
      return 'settled'
    }
    const proof = await this.lookup(row.sessionId, row.operationId, row.receiver, false)
    if (proof === 'timeout') {
      this.store.markUnknown(row, 'receipt-timeout')
      return 'timeout'
    }
    if (proof.state === 'accepted') {
      this.accept(row, proof.receipt, () => this.deps.runtime.chargeRecovered(row))
    } else if (proof.state === 'absent') {
      this.deps.budget?.release(row)
      this.store.fail(row, failure ?? 'not-admitted')
    } else {
      this.store.markUnknown(row, failure ?? row.reason ?? 'unconfirmed')
    }
    return 'settled'
  }

  private accept(row: BotDeliveryRow, receipt: BotDeliveryReceipt, charge: () => void): void {
    this.store.accept(row, receipt, () => {
      charge()
      const admission = this.store.admissionContext(row.id)
      if (admission !== null) {
        this.deps.budget?.commit(admission)
      }
    })
  }

  /** `answered`: the host itself just took this Claude send, which proves it where no receipt can
   *  be read. Mercury sends and lost attempts are proved only by their receipts. */
  private async lookup(
    sessionId: string,
    clientMessageId: string | null,
    receiver: 'claude' | 'mercury' | null,
    answered: true
  ): Promise<BotReceiptLookup>
  private async lookup(
    sessionId: string,
    clientMessageId: string | null,
    receiver: 'claude' | 'mercury' | null,
    answered: false
  ): Promise<BotReceiptLookup | 'timeout'>
  private async lookup(
    sessionId: string,
    clientMessageId: string | null,
    receiver: 'claude' | 'mercury' | null,
    answered: boolean
  ): Promise<BotReceiptLookup | 'timeout'> {
    if (receiver === null) {
      return { state: 'unknown' }
    }
    try {
      const pending = this.deps.runtime.receipt(sessionId, clientMessageId, receiver)
      if (pending === null) {
        return answered && receiver === 'claude'
          ? { state: 'accepted', receipt: { kind: 'host', clientMessageId } }
          : { state: 'unknown' }
      }
      const read: { proof?: BotReceiptLookup } = {}
      const settled = await settleWithin(
        pending.then((proof) => {
          read.proof = proof
        }),
        this.deps.receiptTimeoutMs ?? BOT_DELIVERY_RECEIPT_TIMEOUT_MS
      )
      if (read.proof !== undefined) {
        return read.proof
      }
      return settled === 'timeout' && !answered ? 'timeout' : { state: 'unknown' }
    } catch (error) {
      this.warn('a bot delivery receipt could not be read', { error: errorText(error) })
      return { state: 'unknown' }
    }
  }
}
