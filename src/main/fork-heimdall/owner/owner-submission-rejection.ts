import type { WatcherRunner } from '../runner-state'
import type { OwnerDeviationEscalation } from './deviation-ledger'

type CachedOwnerSubmissionRejection = {
  escalationId: string
  reason: string
}

const rejectedOwnerSubmissions = new WeakMap<WatcherRunner, CachedOwnerSubmissionRejection>()

/** Keeps a rejected, non-durable preflight diagnostic for this escalation's next applicable prompt. */
export function rememberOwnerSubmissionRejection(
  runner: WatcherRunner,
  pending: OwnerDeviationEscalation,
  reason: string
): void {
  rejectedOwnerSubmissions.set(runner, {
    escalationId: pending.escalationId,
    reason
  })
}

/** A corrected ready submission supersedes any earlier invalid-input diagnostic for this turn. */
export function clearOwnerSubmissionRejection(
  runner: WatcherRunner,
  pending: OwnerDeviationEscalation
): void {
  const cached = rejectedOwnerSubmissions.get(runner)
  if (cached?.escalationId === pending.escalationId) {
    rejectedOwnerSubmissions.delete(runner)
  }
}

export function cachedOwnerSubmissionRejection(
  runner: WatcherRunner,
  pending: OwnerDeviationEscalation
): string | undefined {
  const cached = rejectedOwnerSubmissions.get(runner)
  return cached?.escalationId === pending.escalationId ? cached.reason : undefined
}
