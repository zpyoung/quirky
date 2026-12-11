import type { AsyncProfileStateAuthority } from './profile-state-authority'
import type { PrimaryStateWriteOperationsContext } from './primary-state-write-context'
import { markPrimaryStateWriteDurable } from './primary-state-write-runtime'
import {
  prepareSelectiveProfileStateWrite,
  type PreparedSelectiveProfileStateWrite
} from './profile-state-selective-write'
import { mapSecretOperation, type SecretOperation } from '../../../shared/secret-store'
import type { ProtectedSecretRetentionUpdate } from '../../protected-secret-persistence'

type PreparedPrimaryWrite = {
  completion: Promise<unknown>
  stateHash: string | null
  protectedSecretUpdates: ProtectedSecretRetentionUpdate[]
}

/** The queued operation owns its captured intent; later edits belong to the next write. */
export async function writeProfileStateInWorker(
  { runtime, serialization }: PrimaryStateWriteOperationsContext,
  authority: AsyncProfileStateAuthority
): Promise<boolean> {
  const admission = authority.assertWritable()
  if (admission) {
    await admission
  }
  const generation = runtime.writeGeneration
  const dirtyDomains = runtime.dirtyProfileStateDomains
  const automationRuns = runtime.pendingAutomationRunsAfter
  runtime.dirtyProfileStateDomains = new Set()
  runtime.pendingAutomationRunsAfter = undefined

  const restoreIntent = (): void => {
    if (dirtyDomains === null) {
      runtime.dirtyProfileStateDomains = null
    } else if (runtime.dirtyProfileStateDomains !== null) {
      for (const domain of dirtyDomains) {
        runtime.dirtyProfileStateDomains.add(domain)
      }
    }
    runtime.pendingAutomationRunsAfter ??= automationRuns
  }

  try {
    const candidate = beginWrite(
      authority,
      serialization,
      dirtyDomains,
      automationRuns,
      runtime.lastWrittenStateHash,
      () => runtime.writeGeneration === generation
    )
    const prepared = candidate instanceof Promise ? await candidate : candidate
    if (!prepared) {
      restoreIntent()
      return false
    }
    await prepared.completion
    runtime.protectedSecrets.commitRetentionUpdates(prepared.protectedSecretUpdates)
    runtime.lastWrittenStateHash =
      runtime.writeGeneration === generation ? prepared.stateHash : null
    markPrimaryStateWriteDurable(runtime, generation)
    if (runtime.writeGeneration === generation) {
      if (runtime.writeTimer) {
        clearTimeout(runtime.writeTimer)
        runtime.writeTimer = null
      }
      runtime.firstPendingSaveAt = null
    }
  } catch (error) {
    restoreIntent()
    throw error
  }
  try {
    authority.scheduleBackup?.()
  } catch (error) {
    console.error('[persistence] Failed to schedule profile state backup:', error)
  }
  return true
}

/** Release copied payloads before the acknowledgement; retain only commit bookkeeping. */
function beginWrite(
  authority: AsyncProfileStateAuthority,
  serialization: PrimaryStateWriteOperationsContext['serialization'],
  dirtyDomains: ReadonlySet<string> | null,
  automationRuns: PrimaryStateWriteOperationsContext['runtime']['pendingAutomationRunsAfter'],
  lastWrittenStateHash: string | null,
  isCurrent: () => boolean
): SecretOperation<PreparedPrimaryWrite | undefined> {
  const selective = prepareSelectiveProfileStateWrite(
    authority,
    serialization,
    dirtyDomains,
    automationRuns
  )
  return mapSecretOperation<
    PreparedSelectiveProfileStateWrite | undefined,
    PreparedPrimaryWrite | undefined
  >(selective, (selection) => {
    if (!isCurrent()) {
      return undefined
    }
    if (selection) {
      const completion =
        selection.automationRuns !== undefined
          ? authority.writeSerializedAutomationRuns(
              selection.replacements,
              selection.automationRuns
            )
          : authority.writeSerializedDomains(selection.replacements)
      return {
        completion,
        stateHash: null,
        protectedSecretUpdates: selection.protectedSecretUpdates
      }
    }
    return mapSecretOperation(serialization.buildStateToSave(true), (complete) => {
      if (!isCurrent()) {
        return undefined
      }
      const unchanged = complete.stateHash === lastWrittenStateHash
      const completion = unchanged
        ? authority.assertCurrentRevision()
        : complete.domains
          ? authority.writeCompleteSerializedDomains(complete.domains)
          : authority.writeSerializedState(complete.payload)
      return {
        completion,
        stateHash: complete.stateHash,
        protectedSecretUpdates: unchanged ? [] : complete.protectedSecretUpdates
      }
    })
  })
}
