import type { StoreRuntimeState } from './store-runtime-state'
import { collectCommittedTerminalScrollbackGarbage } from './terminal-session-cleanup'

export type PrimaryStateWriteOperationsRuntime = Pick<
  StoreRuntimeState,
  | 'activeViewPreference'
  | 'dataFile'
  | 'dirtyProfileStateDomains'
  | 'durableMutationPhase'
  | 'fatalMutationError'
  | 'flushOrThrow'
  | 'runDurableMutation'
  | 'firstPendingSaveAt'
  | 'lastDurableWriteGeneration'
  | 'lastWrittenStateHash'
  | 'pendingSnapshotFileWork'
  | 'pendingScrollbackDeletes'
  | 'pendingAutomationRunsAfter'
  | 'pendingWrite'
  | 'profileMaintenancePending'
  | 'profileStateAuthority'
  | 'protectedSecrets'
  | 'retainedScrollbackRefsByMigrationId'
  | 'quitFlushStarted'
  | 'state'
  | 'terminalScrollbackSnapshotStorage'
  | 'writeGeneration'
  | 'writeTimer'
  | 'writesFrozen'
  | 'workspaceSessionWriteListeners'
  | 'workspaceSessionOperationListeners'
>

export function markPrimaryStateWriteDurable(
  runtime: PrimaryStateWriteOperationsRuntime,
  generation: number,
  wroteWorkspaceSession: boolean
): void {
  runtime.lastDurableWriteGeneration = Math.max(runtime.lastDurableWriteGeneration, generation)
  // A later session edit may have queued deletions this commit did not publish.
  if (wroteWorkspaceSession && runtime.writeGeneration === generation) {
    collectCommittedTerminalScrollbackGarbage(runtime)
  }
}

export function canReuseDurableProfileState(
  runtime: Pick<StoreRuntimeState, 'lastWrittenStateHash' | 'profileStateAuthority'>,
  stateHash: string
): boolean {
  if (stateHash !== runtime.lastWrittenStateHash) {
    return false
  }
  const authority = runtime.profileStateAuthority
  if (authority?.asynchronous) {
    throw new Error('Live profile persistence requires an awaited revision check')
  }
  if (authority && !authority.assertCurrentRevision) {
    return false
  }
  authority?.assertCurrentRevision?.()
  return true
}

export async function stopAfterFailedPrimaryStateMutation(
  runtime: PrimaryStateWriteOperationsRuntime,
  error: unknown
): Promise<void> {
  // A throwing callback never returns its rollback; do not persist a partial edit.
  runtime.writesFrozen = true
  runtime.quitFlushStarted = true
  runtime.fatalMutationError = error instanceof Error ? error : new Error(String(error))
  if (runtime.writeTimer) {
    clearTimeout(runtime.writeTimer)
    runtime.writeTimer = null
  }
  await runtime.profileStateAuthority?.close?.()
}
