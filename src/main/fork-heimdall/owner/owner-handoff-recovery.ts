import {
  getLatestEscalations,
  hasPendingAttemptOutcome
} from '../../../shared/fork-heimdall/ledger-queries'
import type { WatcherLedger } from '../../../shared/fork-heimdall/ledger-types'
import { parkEscalationId } from '../../../shared/fork-heimdall/park-escalation-id'
import type {
  WatcherEnrollment,
  WatcherParkReason
} from '../../../shared/fork-heimdall/watcher-types'
import {
  decodeReason,
  isOwnerDeviationEscalation,
  notifyOwnerHandoff,
  OWNER_HANDOFF_NOTIFIED_EVIDENCE_KIND,
  type DeviationRecordDependencies,
  type OwnerDeviationEscalation
} from './deviation-ledger'

type OwnerParkReason = Extract<WatcherParkReason, { kind: 'owner-escalation' }>

type PendingOwnerHandoff = {
  entry: OwnerDeviationEscalation
  notify: boolean
  park: OwnerParkReason | null
}

function notifiedOperationId(payload: unknown): string | null {
  return typeof payload === 'object' &&
    payload !== null &&
    'operationId' in payload &&
    typeof payload.operationId === 'string'
    ? payload.operationId
    : null
}

/** Transfers to a human whose notification or park a crash, or another park, left undone. */
export function pendingOwnerHandoffs(
  ledger: WatcherLedger,
  paused: boolean
): PendingOwnerHandoff[] {
  const latest = getLatestEscalations(ledger)
  const alreadyParked = latest.some(
    (entry) => entry.status === 'open' && entry.escalationKind.startsWith('park-')
  )
  const pending: PendingOwnerHandoff[] = []
  let parkClaimed = paused || alreadyParked
  for (const entry of latest) {
    if (entry.status !== 'escalated' || !isOwnerDeviationEscalation(entry)) {
      continue
    }
    const decoded = decodeReason(entry.reason)
    const handoff = decoded?.handoff
    if (!decoded || !handoff) {
      continue
    }
    const since = ledger.entries.slice(
      ledger.entries.findIndex((candidate) => candidate.eventId === entry.eventId) + 1
    )
    // a stop ends the wait; nothing recorded before it may notify or park afterwards
    if (
      since.some(
        (candidate) =>
          candidate.kind === 'terminal' ||
          (candidate.kind === 'escalation' && candidate.escalationKind === 'control-disarm')
      )
    ) {
      continue
    }
    const notify = !since.some(
      (candidate) =>
        candidate.kind === 'evidence' &&
        candidate.evidenceKind === OWNER_HANDOFF_NOTIFIED_EVIDENCE_KIND &&
        notifiedOperationId(candidate.payload) === handoff.operationId
    )
    const reason: OwnerParkReason = {
      kind: 'owner-escalation',
      escalationId: entry.escalationId,
      reason: decoded.note
    }
    const parkId = parkEscalationId(ledger.watcherId, reason)
    const park =
      !parkClaimed &&
      handoff.parks &&
      !since.some(
        (candidate) => candidate.kind === 'escalation' && candidate.escalationId === parkId
      )
        ? reason
        : null
    parkClaimed ||= park !== null
    if (notify || park) {
      pending.push({ entry, notify, park })
    }
  }
  return pending
}

/** A parked or paused watcher still pulses for unsettled work or an interrupted handoff. */
export function restoredRunnerNeedsPulse(
  store: { read(watcherId: string): WatcherLedger },
  enrollment: Pick<WatcherEnrollment, 'watcherId' | 'enabled' | 'paused' | 'terminalAtMs'>
): boolean {
  if (enrollment.terminalAtMs !== null) {
    return false
  }
  if (enrollment.enabled && !enrollment.paused) {
    return true
  }
  const ledger = store.read(enrollment.watcherId)
  return (
    hasPendingAttemptOutcome(ledger) || pendingOwnerHandoffs(ledger, enrollment.paused).length > 0
  )
}

export function completeOwnerHandoffs(
  dependencies: DeviationRecordDependencies,
  watcherId: string,
  paused: boolean,
  park: (reason: OwnerParkReason) => void
): void {
  for (const pending of pendingOwnerHandoffs(dependencies.ledgerStore.read(watcherId), paused)) {
    if (pending.notify) {
      notifyOwnerHandoff(dependencies, watcherId, pending.entry)
    }
    if (pending.park) {
      park(pending.park)
    }
  }
}
