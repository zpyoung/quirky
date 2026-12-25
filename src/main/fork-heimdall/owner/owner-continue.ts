import type { AutoResumableParkKind } from '../runner-status'
import type { WatcherRunner } from '../runner-state'
import { unresolvedWorkerEscalations, workerEscalationParkReleasable } from '../runner-worker-state'
import { resolveWorkerEscalation } from '../worker-escalation-record'
import {
  decodeOwnerDeviation,
  resolveDeviation,
  type DeviationRecordDependencies,
  type OwnerDeviationEscalation
} from './deviation-ledger'

/**
 * Settles the deviation an owner answered with `continue`. A worker escalation is settled at its
 * source as well: left open, the next tick would record it as a new deviation and keep its park.
 */
export function applyOwnerContinue(
  deps: {
    ledgerRecord: DeviationRecordDependencies
    readyToResume(parkKind: AutoResumableParkKind): void
  },
  runner: WatcherRunner,
  pending: OwnerDeviationEscalation
): void {
  const { ledgerRecord } = deps
  const watcherId = runner.enrollment.watcherId
  const deviation = decodeOwnerDeviation(pending)
  if (deviation?.kind === 'worker-escalation') {
    const escalation = unresolvedWorkerEscalations(ledgerRecord.ledgerStore.read(watcherId)).find(
      (entry) => entry.escalationId === deviation.escalationId
    )
    if (escalation) {
      resolveWorkerEscalation(ledgerRecord, watcherId, escalation)
    }
    if (
      !runner.enrollment.enabled &&
      workerEscalationParkReleasable(ledgerRecord.ledgerStore.read(watcherId))
    ) {
      deps.readyToResume('park-worker-escalation')
    }
  }
  // last, so a crash above replays the owner's reply on the next tick
  resolveDeviation(ledgerRecord, watcherId, pending)
}
