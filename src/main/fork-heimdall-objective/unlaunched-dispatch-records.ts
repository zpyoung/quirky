import type { LeaseGuard } from '../../shared/fork-heimdall/kind-contract'
import type { WatcherLedger } from '../../shared/fork-heimdall/ledger-types'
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

/** Ends the records of this task's earlier tries that a restart cut off before their worker started. */
export async function retireUnlaunchedDispatches(args: {
  objectiveStore: ObjectiveStore
  ledger: WatcherLedger
  watcherId: string
  revisionId: string
  taskKey: string
  attemptFingerprint: string
  lease: LeaseGuard
}): Promise<void> {
  const launched = new Set(
    args.ledger.entries.flatMap((entry) =>
      entry.kind === 'attempt' && entry.dispatchId !== undefined ? [entry.fingerprint] : []
    )
  )
  for (const record of args.objectiveStore.listDispatches(args.watcherId)) {
    if (
      record.revisionId === args.revisionId &&
      record.taskKey === args.taskKey &&
      record.attemptFingerprint !== args.attemptFingerprint &&
      record.dispatchId === null &&
      !launched.has(record.attemptFingerprint) &&
      (record.state === 'running' || record.state === 'resolving-conflict')
    ) {
      await args.lease.assertHeld()
      args.objectiveStore.saveDispatch({ ...record, state: 'failed', setupState: 'retained' })
    }
  }
}
