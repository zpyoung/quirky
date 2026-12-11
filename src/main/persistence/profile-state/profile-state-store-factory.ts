import type { AutomationStorageAuthority } from '../scheduling-automations/automation-owner-projection'
import type { ProfileStateAuthorityInitialState } from '../loading-store/profile-state-authority'
import type { ProfileStateSqliteAuthority } from './profile-state-sqlite-authority'
import { Store } from '../loading-store/store'
import {
  mapSecretOperation,
  requireSynchronousSecretOperation,
  type SecretOperation
} from '../../../shared/secret-store'
import { prepareProfileStateAuthority } from './profile-state-authority-bootstrap'
import type { ProfileStateStorageClassification } from './profile-state-storage-classification'

export type ProfileStateStoreFactoryOptions = {
  userDataPath?: string
  dataFile: string
  databaseFile: string
  profileId: string
  storageAuthority?: AutomationStorageAuthority
}

export class ProfileStateStoreFactoryError extends Error {
  readonly code = 'profile-state-authority-required' as const

  constructor(message: string) {
    super(message)
    this.name = 'ProfileStateStoreFactoryError'
  }
}

export type ProfileStateStoreFactoryResult = {
  store: Store
  backend: 'sqlite'
  classification: ProfileStateStorageClassification
  migrated: boolean
}

/** Centralize authority selection for desktop, quirkyd and offline callers. */
export function createProfileStateStore(
  options: ProfileStateStoreFactoryOptions
): ProfileStateStoreFactoryResult {
  const { initialState, ...prepared } = requireSynchronousSecretOperation(
    prepareProfileStateStore(options)
  )
  try {
    return {
      ...prepared,
      store: new Store({
        dataFile: options.dataFile,
        storageAuthority: options.storageAuthority,
        profileStateAuthority: initialState.authority,
        initialAuthorityState: initialState
      })
    }
  } catch (error) {
    // Store construction owns the authority only after its load boundary succeeds.
    initialState.authority.close?.()
    throw error
  }
}

type PreparedProfileStateStore = Omit<ProfileStateStoreFactoryResult, 'store'> & {
  initialState: ProfileStateAuthorityInitialState<ProfileStateSqliteAuthority>
}

/** Admission is shared by live worker startup and synchronous offline operations. */
export function prepareProfileStateStore(
  options: ProfileStateStoreFactoryOptions,
  { deferIntegrityToWriter = false }: { deferIntegrityToWriter?: boolean } = {}
): SecretOperation<PreparedProfileStateStore> {
  return mapSecretOperation(
    prepareProfileStateAuthority({
      ...options,
      allowEmptyProfileState: true,
      deferIntegrityToWriter
    }),
    (bootstrap) => {
      if (bootstrap.authority === undefined) {
        throw new ProfileStateStoreFactoryError(
          'Writable profiles require SQLite database and backup support. Use Quirky or its pinned Node runtime.'
        )
      }

      return {
        backend: 'sqlite',
        classification: bootstrap.classification,
        migrated: bootstrap.migrated,
        initialState: bootstrap.initialState
      }
    }
  )
}
