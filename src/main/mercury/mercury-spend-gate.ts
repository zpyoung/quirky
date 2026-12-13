// The boundary every billable Mercury call crosses before it reaches Anthropic. Each relayed
// request, retries included, reserves first and settles once; nothing is billed without a
// reservation. Until metered limits exist, the only reservation granted is one inside a turn you
// sent yourself, and every call is bounded.

import { randomUUID } from 'node:crypto'

export type MercurySpendRequest = {
  profileKey: string
  model: string
  /** The request's own cap on output tokens, which bounds what one call can bill. */
  maxOutputTokens: number
  requestBytes: number
}

export type MercuryObservedUsage = {
  inputTokens: number | null
  outputTokens: number | null
  cacheReadTokens: number | null
  cacheWriteTokens: number | null
}

export type MercurySpendRefusal = 'unattended-unmetered' | 'turn-call-limit' | 'output-limit'

export type MercurySpendReservation = { id: string; profileKey: string; turnKey: string }

export type MercurySpendDecision =
  | { ok: true; reservation: MercurySpendReservation }
  | { ok: false; reason: MercurySpendRefusal }

/** What #1006 implements with limits; the relay depends on nothing more. */
export type MercurySpendGate = {
  reserve(request: MercurySpendRequest): MercurySpendDecision
  /** Exactly once per reservation. `usage` is null when the call ended without reporting it, which
   *  keeps the reservation's bound as the uncertain amount. */
  settle(reservation: MercurySpendReservation, usage: MercuryObservedUsage | null): void
}

/** Calls one turn may make, retries included; a tool-free turn needs only a few. */
export const MERCURY_CALLS_PER_TURN = 16
export const MERCURY_MAX_OUTPUT_TOKENS = 32_768

type OpenTurn = { profileKey: string; calls: number }

/**
 * Grants calls only while a turn you sent is open on that profile. A wake, a timer, a channel
 * message or anything else Mercury starts by itself has no open turn, so its calls are refused.
 */
export class OwnerTurnSpendGate implements MercurySpendGate {
  private readonly turns = new Map<string, OpenTurn>()
  private readonly live = new Map<string, number>()
  private uncertainTokens = 0

  /** Opens a window for one owner-sent turn; the returned close ends it. Idempotent per key. */
  openOwnerTurn(profileKey: string, turnKey: string): () => void {
    if (!this.turns.has(turnKey)) {
      this.turns.set(turnKey, { profileKey, calls: 0 })
    }
    return () => this.turns.delete(turnKey)
  }

  closeProfile(profileKey: string): void {
    for (const [key, turn] of this.turns) {
      if (turn.profileKey === profileKey) {
        this.turns.delete(key)
      }
    }
  }

  reserve(request: MercurySpendRequest): MercurySpendDecision {
    if (request.maxOutputTokens > MERCURY_MAX_OUTPUT_TOKENS) {
      return { ok: false, reason: 'output-limit' }
    }
    const open = [...this.turns.entries()].filter(
      ([, turn]) => turn.profileKey === request.profileKey
    )
    if (open.length === 0) {
      return { ok: false, reason: 'unattended-unmetered' }
    }
    const available = open.find(([, turn]) => turn.calls < MERCURY_CALLS_PER_TURN)
    if (!available) {
      return { ok: false, reason: 'turn-call-limit' }
    }
    const [turnKey, turn] = available
    turn.calls += 1
    const reservation = { id: randomUUID(), profileKey: request.profileKey, turnKey }
    this.live.set(reservation.id, request.maxOutputTokens)
    return { ok: true, reservation }
  }

  settle(reservation: MercurySpendReservation, usage: MercuryObservedUsage | null): void {
    const bound = this.live.get(reservation.id)
    if (bound === undefined) {
      return
    }
    this.live.delete(reservation.id)
    // without reported usage the bound stays counted, so a lost stream never reads as free
    if (usage === null || usage.outputTokens === null) {
      this.uncertainTokens += bound
    }
  }

  /** Output reserved by calls still in flight or that ended without usage, for #1006. */
  uncertainOutputTokens(): number {
    let total = this.uncertainTokens
    for (const bound of this.live.values()) {
      total += bound
    }
    return total
  }
}
