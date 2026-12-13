// The boundary every billable Mercury call crosses before it reaches Anthropic. Each outbound
// attempt, retries included, reserves its worst case in the durable ledger first and settles once;
// nothing is sent without a reservation. An attempt is attributed by the grant its admission
// carries. An owner that can't send grants gets only the turns you send, one at a time per profile.

import type { MercurySpendRefusal } from '../../shared/mercury-spend'
import type { MercuryAttempt, MercuryReservation, MercurySpendLedger } from './mercury-spend-ledger'

export type MercuryObservedUsage = {
  inputTokens: number | null
  outputTokens: number | null
  cacheReadTokens: number | null
  cacheWriteTokens: number | null
}

export type { MercurySpendRefusal }

/** What the relay depends on. */
export type MercurySpendGate = {
  reserve(attempt: MercuryAttempt): MercuryReservation
  /** Exactly once per granted reservation. `usage` is null when the call ended without reporting
   *  it, which keeps the reservation's bound as the uncertain amount. */
  settle(attemptId: string, usage: MercuryObservedUsage | null): void
}

/** Attempts one owner-sent turn may make on an owner without grants, retries included. */
export const MERCURY_CALLS_PER_TURN = 16
export const MERCURY_MAX_OUTPUT_TOKENS = 32_768

type OpenTurn = { profileKey: string; calls: number }

export class LedgerSpendGate implements MercurySpendGate {
  private readonly turns = new Map<string, OpenTurn>()

  constructor(private readonly ledger: MercurySpendLedger) {}

  /**
   * Opens the window for one turn you sent to an owner that can't name its calls; the returned
   * close ends it. Idempotent per turn; a second turn on the same profile is refused, since no
   * grant-less call could be told apart from the first one's.
   */
  openOwnerTurn(profileKey: string, turnKey: string): () => void {
    const key = `${profileKey}\u0000${turnKey}`
    for (const [other, turn] of this.turns) {
      if (turn.profileKey === profileKey && other !== key) {
        throw new Error('Another turn you sent is still running on this Mercury profile.')
      }
    }
    if (!this.turns.has(key)) {
      this.turns.set(key, { profileKey, calls: 0 })
    }
    return () => this.turns.delete(key)
  }

  closeProfile(profileKey: string): void {
    for (const [key, turn] of this.turns) {
      if (turn.profileKey === profileKey) {
        this.turns.delete(key)
      }
    }
  }

  reserve(attempt: MercuryAttempt): MercuryReservation {
    return this.ledger.reserve(attempt, () => this.takeOwnerTurnCall(attempt.profileKey))
  }

  settle(attemptId: string, usage: MercuryObservedUsage | null): void {
    try {
      this.ledger.settle(attemptId, usage)
    } catch {
      // an unwritable ledger keeps the attempt reserved, which counts its whole bound
    }
  }

  private takeOwnerTurnCall(profileKey: string): boolean {
    const open = [...this.turns.values()].filter((turn) => turn.profileKey === profileKey)
    if (open.length !== 1 || open[0].calls >= MERCURY_CALLS_PER_TURN) {
      return false
    }
    open[0].calls += 1
    return true
  }
}
