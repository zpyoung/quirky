import type { DeviationRecordDependencies } from './deviation-ledger'

export type OwnerSend = {
  evidenceKind: 'owner-brief-sending' | 'owner-worker-message-sending'
  wakeToken: string
}

export function ownerSendRecorded(
  { ledgerStore }: Pick<DeviationRecordDependencies, 'ledgerStore'>,
  watcherId: string,
  send: OwnerSend
): boolean {
  return ledgerStore
    .read(watcherId)
    .entries.some(
      (entry) =>
        entry.kind === 'evidence' &&
        entry.evidenceKind === send.evidenceKind &&
        entry.payload === send.wakeToken
    )
}

/** Saved before the send, so a lost answer or a restart never sends it again. False if already saved. */
export function recordOwnerSendOnce(
  dependencies: DeviationRecordDependencies,
  watcherId: string,
  send: OwnerSend
): boolean {
  if (ownerSendRecorded(dependencies, watcherId, send)) {
    return false
  }
  dependencies.ledgerStore.append(watcherId, {
    eventId: dependencies.createId(),
    watcherId,
    atMs: dependencies.now(),
    origin: 'owner',
    class: 'fact',
    kind: 'evidence',
    evidenceKind: send.evidenceKind,
    payload: send.wakeToken
  })
  return true
}
