// The boundary every billable Mercury call crosses before it reaches Anthropic. Each outbound
// attempt, retries included, reserves its worst case in the durable ledger first and settles once;
// nothing is sent without a reservation. An attempt is attributed by the grant its admission
// carries, and an attempt without one is refused: an owner that can't send grants spends nothing.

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

export const MERCURY_MAX_OUTPUT_TOKENS = 32_768

export class LedgerSpendGate implements MercurySpendGate {
  constructor(readonly ledger: MercurySpendLedger) {}

  reserve(attempt: MercuryAttempt): MercuryReservation {
    return this.ledger.reserve(attempt)
  }

  settle(attemptId: string, usage: MercuryObservedUsage | null): void {
    try {
      this.ledger.settle(attemptId, usage)
    } catch {
      // an unwritable ledger keeps the attempt reserved, which counts its whole bound
    }
  }
}
