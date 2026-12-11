import { Store } from '../loading-store/store'
import {
  prepareProfileStateStore,
  type ProfileStateStoreFactoryOptions,
  type ProfileStateStoreFactoryResult
} from './profile-state-store-factory'
import { ProfileStateWorkerAuthority } from './profile-state-worker-authority'
import { ProfileStateDatabaseOpenError } from './profile-state-database-errors'
import { openProfileStateDatabaseReadOnly } from './profile-state-database'
import { ProfileStateRecoveryRequiredError } from './profile-state-recovery-required'
import { ProfileStateWriterError } from './profile-state-writer-errors'

/** Publish live state only after its exact bootstrap revision has a worker owner. */
export async function createLiveProfileStateStore(
  options: ProfileStateStoreFactoryOptions,
  workerOptions: {
    workerPath?: string
    backupWorkerPath?: string
    onFailure?: (error: Error) => void
    onSaveDelayChanged?: (delayed: boolean) => void
  } = {}
): Promise<ProfileStateStoreFactoryResult> {
  const { initialState: initial, ...prepared } = await prepareProfileStateStore(options, {
    deferIntegrityToWriter: true
  })

  // Consume before retirement: the bootstrap snapshot carries the original revision fence.
  const parsed = initial.takeParsedState?.()
  const serializedState = initial.serializedState
  const authority = new ProfileStateWorkerAuthority(
    initial.authority.retireForWorker(),
    workerOptions
  )
  let admitted = false
  try {
    await authority.ready
    admitted = true
    const initialAuthorityState = initial.takeParsedState
      ? { authority, takeParsedState: () => parsed }
      : { authority, serializedState }
    return {
      ...prepared,
      store: await Store.open({
        dataFile: options.dataFile,
        storageAuthority: options.storageAuthority,
        profileStateAuthority: authority,
        initialAuthorityState: {
          ...initialAuthorityState,
          unboundPaneAliases: initial.unboundPaneAliases
        }
      })
    }
  } catch (error) {
    try {
      await authority.close()
    } catch (closeError) {
      console.error('[persistence] Failed to close a refused profile writer:', closeError)
    }
    if (!admitted && prepared.classification === 'sqlite-only') {
      if (error instanceof ProfileStateDatabaseOpenError && error.code !== 'newer-schema') {
        throw new ProfileStateRecoveryRequiredError(options, error)
      }
      if (error instanceof ProfileStateWriterError) {
        try {
          openProfileStateDatabaseReadOnly(options.databaseFile, options.profileId).db.close()
        } catch (openError) {
          if (
            openError instanceof ProfileStateDatabaseOpenError &&
            openError.code === 'newer-schema'
          ) {
            throw openError
          }
          throw new ProfileStateRecoveryRequiredError(options, openError)
        }
      }
    }
    throw error
  }
}
