import { writeSelectiveProfileState } from './profile-state-selective-write'
import type { PrimaryStateWriteOperationsContext } from './primary-state-write-context'
import {
  canReuseDurableProfileState,
  capturePrimaryStateScrollbackCleanup,
  markPrimaryStateWriteDurable
} from './primary-state-write-runtime'

export function writeToDiskSync(
  context: PrimaryStateWriteOperationsContext,
  opts: { expectedGeneration?: number } = {}
): boolean {
  const { runtime, serialization } = context
  if (runtime.fatalMutationError) {
    throw runtime.fatalMutationError
  }
  if (runtime.writesFrozen) {
    return false
  }
  const authority = runtime.profileStateAuthority
  if (!authority) {
    throw new Error('Writable Store construction requires a SQLite profile-state authority')
  }
  if (authority.asynchronous) {
    throw new Error('Live profile persistence requires an awaited flush')
  }
  const generation = opts.expectedGeneration ?? runtime.writeGeneration
  const isCurrent = () => runtime.writeGeneration === generation
  const cleanup = capturePrimaryStateScrollbackCleanup(runtime, runtime.dirtyProfileStateDomains)
  const selective = writeSelectiveProfileState(
    authority,
    serialization,
    cleanup.domains,
    runtime.pendingAutomationRunsAfter,
    isCurrent
  )
  if (selective.handled) {
    if (selective.aborted) {
      return false
    }
    if (selective.consumedAutomationRuns) {
      runtime.pendingAutomationRunsAfter = undefined
    }
    if (isCurrent()) {
      runtime.dirtyProfileStateDomains = new Set()
    }
    runtime.lastWrittenStateHash = null
    runtime.protectedSecrets.commitRetentionUpdates(selective.protectedSecretUpdates)
    markPrimaryStateWriteDurable(runtime, generation, cleanup.refs)
    authority.scheduleBackup?.()
    return true
  }
  const built = serialization.buildStateToSave(
    authority.writeCompleteSerializedDomains !== undefined
  )
  const { stateHash, protectedSecretUpdates } = built
  if (!isCurrent()) {
    return false
  }
  // The authority fences the revision even when the complete state is unchanged.
  if (cleanup.refs.length === 0 && canReuseDurableProfileState(runtime, stateHash)) {
    runtime.dirtyProfileStateDomains = new Set()
    runtime.pendingAutomationRunsAfter = undefined
    markPrimaryStateWriteDurable(runtime, generation, cleanup.refs)
    return true
  }
  if (built.domains && authority.writeCompleteSerializedDomains) {
    authority.writeCompleteSerializedDomains(built.domains)
  } else {
    authority.writeSerializedState(built.payload)
  }
  if (isCurrent()) {
    runtime.dirtyProfileStateDomains = new Set()
    runtime.pendingAutomationRunsAfter = undefined
    runtime.lastWrittenStateHash = stateHash
    runtime.protectedSecrets.commitRetentionUpdates(protectedSecretUpdates)
  } else {
    runtime.lastWrittenStateHash = null
  }
  markPrimaryStateWriteDurable(runtime, generation, cleanup.refs)
  authority.scheduleBackup?.()
  return true
}
