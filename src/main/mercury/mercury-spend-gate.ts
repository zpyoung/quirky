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
  /** Exactly once per reservation. `usage` is null when the call ended without reporting it, which
   *  keeps the reservation's bound as the uncertain amount. */
  settle(attemptId: string, usage: MercuryObservedUsage | null): void
}

/** Attempts one owner-sent turn may make on an owner without grants, retries included. */
export const MERCURY_CALLS_PER_TURN = 16
export const MERCURY_MAX_OUTPUT_TOKENS = 32_768

type OpenTurn = { turnKey: string; calls: number }

/** A turn was asked to open while another was open on the same profile. */
export class MercuryTurnBusyError extends Error {
  constructor() {
    super('Another turn is running on this Mercury profile. Send this one once it ends.')
  }
}

export class LedgerSpendGate implements MercurySpendGate {
  /** At most one per profile: a grant-less call names its profile but not its turn. */
  private readonly turns = new Map<string, OpenTurn>()

  constructor(private readonly ledger: MercurySpendLedger) {}

  /**
   * Opens the profile's one window for a turn you sent to an owner that can't name its calls; the
   * returned close ends that turn only. Opening the same turn again returns another close for it.
   * Throws `MercuryTurnBusyError` while a different turn is open on the profile.
   */
  openOwnerTurn(profileKey: string, turnKey: string): () => void {
    const open = this.turns.get(profileKey)
    if (open && open.turnKey !== turnKey) {
      throw new MercuryTurnBusyError()
    }
    const turn = open ?? { turnKey, calls: 0 }
    this.turns.set(profileKey, turn)
    return () => {
      if (this.turns.get(profileKey) === turn) {
        this.turns.delete(profileKey)
      }
    }
  }

  /** Throws `MercuryTurnBusyError` when a different turn holds the profile's window now. */
  assertTurnFree(profileKey: string, turnKey: string): void {
    const open = this.turns.get(profileKey)
    if (open && open.turnKey !== turnKey) {
      throw new MercuryTurnBusyError()
    }
  }

  closeProfile(profileKey: string): void {
    this.turns.delete(profileKey)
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
    const turn = this.turns.get(profileKey)
    if (!turn || turn.calls >= MERCURY_CALLS_PER_TURN) {
      return false
    }
    turn.calls += 1
    return true
  }
}
