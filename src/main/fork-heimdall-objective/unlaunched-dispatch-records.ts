import type { LeaseGuard } from '../../shared/fork-heimdall/kind-contract'
import { getLatestAttemptForFingerprint } from '../../shared/fork-heimdall/ledger-queries'
import type { WatcherLedger } from '../../shared/fork-heimdall/ledger-types'
import { objectiveAttemptDisposition } from '../../shared/fork-heimdall-objective/decision-context'
import type { ObjectiveDispatchRecord } from '../../shared/fork-heimdall-objective/parallel-types'
import type { ObjectiveStore } from './objective-store'

/**
 * A conflict some worker's report ran into. One without a worker was saved for a redispatch, or by
 * restoring suspended edits, that a restart cut off before the launch.
 */
export function reportedDispatchConflict({
  state,
  dispatchId
}: Pick<ObjectiveDispatchRecord, 'state' | 'dispatchId'>): boolean {
  return state === 'resolving-conflict' && dispatchId !== null
}

/** Ends the records of tries that are over and never had a worker, so they hold neither slot nor task. */
export async function retireUnlaunchedDispatches(args: {
  objectiveStore: ObjectiveStore
  ledger: WatcherLedger
  lease: LeaseGuard
}): Promise<void> {
  const { objectiveStore, ledger } = args
  for (const record of objectiveStore.listDispatches(ledger.watcherId)) {
    if (
      record.dispatchId !== null ||
      (record.state !== 'running' && record.state !== 'resolving-conflict')
    ) {
      continue
    }
    const attempt = getLatestAttemptForFingerprint(ledger, record.attemptFingerprint)
    if (
      attempt !== null &&
      attempt.dispatchId === undefined &&
      objectiveAttemptDisposition(attempt, ledger) === 'not-landed'
    ) {
      await args.lease.assertHeld()
      objectiveStore.saveDispatch({ ...record, state: 'failed', setupState: 'retained' })
    }
  }
}
