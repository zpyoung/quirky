import type { StoreRuntimeState } from './store-runtime-state'
import {
  captureUnreferencedTerminalScrollback,
  collectCommittedTerminalScrollbackGarbage
} from './terminal-session-cleanup'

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

export function capturePrimaryStateScrollbackCleanup(
  runtime: PrimaryStateWriteOperationsRuntime,
  dirtyDomains: Set<string> | null
): { domains: Set<string> | null; refs: string[] } {
  const refs = runtime.pendingSnapshotFileWork ? [] : captureUnreferencedTerminalScrollback(runtime)
  // A ref can move between owners; publish both session domains before reclaiming it.
  const domains =
    refs.length > 0 && dirtyDomains?.size
      ? new Set([...dirtyDomains, 'workspaceSession', 'workspaceSessionsByHostId'])
      : dirtyDomains
  return { domains, refs }
}

export function markPrimaryStateWriteDurable(
  runtime: PrimaryStateWriteOperationsRuntime,
  generation: number,
  scrollbackRefs: readonly string[]
): void {
  runtime.lastDurableWriteGeneration = Math.max(runtime.lastDurableWriteGeneration, generation)
  if (scrollbackRefs.length > 0 && runtime.writeGeneration === generation) {
    runtime.profileStateAuthority?.withCurrentRevisionForCleanup?.(() => {
      collectCommittedTerminalScrollbackGarbage(runtime, scrollbackRefs)
    })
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
