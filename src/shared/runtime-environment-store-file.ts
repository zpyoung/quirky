import { isDeepStrictEqual } from 'node:util'
import { writeSecureFile } from './secure-file'
import {
  JsonStringifyByteLimitError,
  stringifyJsonWithinByteLimit
} from './node-bounded-json-stringify'
import {
  RuntimeEnvironmentStoreSchema,
  type KnownRuntimeEnvironment,
  type RuntimeEnvironmentStore
} from './runtime-environments'
import {
  overlayRuntimeEnvironmentSidecar,
  readRuntimeEnvironmentSidecar,
  RuntimeEnvironmentSidecarInvalidError
} from './runtime-environment-sidecar'
import {
  getEnvironmentStorePath,
  MAX_RUNTIME_ENVIRONMENT_STORE_FILE_BYTES,
  backUpBlankEnvironmentStore,
  EnvironmentStoreConflictError,
  readEnvironmentStoreRecords,
  RuntimeEnvironmentStoreError,
  warnUnreadableEnvironmentState,
  type EnvironmentStoreRecords,
  type EnvironmentStoreRecordsReadOptions
} from './runtime-environment-store-records'

export {
  getEnvironmentStorePath,
  MAX_RUNTIME_ENVIRONMENT_STORE_FILE_BYTES,
  RuntimeEnvironmentStoreError,
  type RuntimeEnvironmentStoreErrorCode
} from './runtime-environment-store-records'

/** The records each command last read, so its write can tell whether another process saved since. */
const observedRecordsByPath = new Map<string, EnvironmentStoreRecords>()

const MAX_CONFLICT_RETRIES = 3

/** Reruns the whole command, so its change and its checks apply to what the other process saved. */
export function retryOnEnvironmentStoreConflict<T>(command: () => T): T {
  for (let retries = 0; ; retries++) {
    try {
      return command()
    } catch (error) {
      if (!(error instanceof EnvironmentStoreConflictError) || retries === MAX_CONFLICT_RETRIES) {
        throw error
      }
    }
  }
}

/**
 * The quirky-environments.json records this build can read. Unreadable ones (corrupt, or written by
 * a newer build) are left out here and carried through every write by writeEnvironmentStore.
 */
export function readPersistedEnvironmentStore(
  userDataPath: string,
  options: EnvironmentStoreRecordsReadOptions = {}
): RuntimeEnvironmentStore {
  const records = readEnvironmentStoreRecords(userDataPath, options)
  const { environments, unreadable } = records
  observedRecordsByPath.set(getEnvironmentStorePath(userDataPath), records)
  if (unreadable.length > 0) {
    warnUnreadableEnvironmentState(
      `Skipping ${unreadable.length} unreadable server record(s) in ${getEnvironmentStorePath(userDataPath)} (ids: ${unreadable.map((record) => record.id ?? '<none>').join(', ')}); they may need a newer version of Quirky and are kept on disk.`
    )
  }
  return {
    version: 1,
    environments: environments.sort((a, b) => a.name.localeCompare(b.name))
  }
}

/** Persisted environments with their sidecar state overlaid; stale sidecar entries are ignored. */
export function readEnvironmentStore(
  userDataPath: string,
  options: EnvironmentStoreRecordsReadOptions = {}
): {
  version: 1
  environments: KnownRuntimeEnvironment[]
} {
  return overlayEnvironmentStoreSidecar(
    userDataPath,
    readPersistedEnvironmentStore(userDataPath, options)
  )
}

/**
 * Overlays sidecar state on records the command already read. Why not reread: the command's first
 * read is its write baseline, and a second read would hide a save another process made in between.
 */
export function overlayEnvironmentStoreSidecar(
  userDataPath: string,
  store: RuntimeEnvironmentStore
): {
  version: 1
  environments: KnownRuntimeEnvironment[]
} {
  let sidecar: ReturnType<typeof readRuntimeEnvironmentSidecar>
  try {
    sidecar = readRuntimeEnvironmentSidecar(userDataPath)
  } catch (error) {
    // Fail closed like the main file: a link we cannot read may pin a host key we must not drop.
    if (error instanceof RuntimeEnvironmentSidecarInvalidError) {
      throw new RuntimeEnvironmentStoreError('runtime_error', error.message)
    }
    throw error
  }
  // Why hide rather than overlay nothing: the unreadable entry may hold this server's SSH pin or
  // deployment ownership, and connecting or editing without it would silently drop that.
  const isHidden = (id: string): boolean => Object.hasOwn(sidecar.unreadable, id)
  const hidden = store.environments.filter((environment) => isHidden(environment.id))
  if (hidden.length > 0) {
    warnUnreadableEnvironmentState(
      `Hiding ${hidden.length} server(s) whose links cannot be read (ids: ${hidden.map((environment) => environment.id).join(', ')}); they may need a newer version of Quirky.`
    )
  }
  return {
    version: 1,
    environments: store.environments
      .filter((environment) => !isHidden(environment.id))
      .map((environment) =>
        overlayRuntimeEnvironmentSidecar(environment, sidecar.entries[environment.id])
      )
  }
}

/**
 * Writes only persisted fields; sidecar state is written by the sidecar module. Records on disk
 * this build cannot read are appended verbatim, in their original order.
 */
export function writeEnvironmentStore(userDataPath: string, store: RuntimeEnvironmentStore): void {
  const path = getEnvironmentStorePath(userDataPath)
  const environments = RuntimeEnvironmentStoreSchema.parse(store).environments
  // the command's own read is the baseline; reading again here would hide a save made since
  // a blank file is replaced in one atomic write, so no reader sees it emptied early
  const onDisk =
    observedRecordsByPath.get(path) ??
    readEnvironmentStoreRecords(userDataPath, { recoverBlankStore: true })
  observedRecordsByPath.delete(path)
  const readableIds = new Set(onDisk.environments.map((environment) => environment.id))
  const unreadableIds = new Set(onDisk.unreadable.map((record) => record.id))
  // A new readable record must not shadow one a newer build owns under the same id.
  if (environments.some(({ id }) => unreadableIds.has(id) && !readableIds.has(id))) {
    throw new RuntimeEnvironmentStoreError(
      'invalid_argument',
      'A server with this id already exists in a format that needs a newer version of Quirky.'
    )
  }
  let unchanged = false
  try {
    writeSecureFile(
      path,
      stringifyJsonWithinByteLimit(
        {
          version: 1,
          environments: [...environments, ...onDisk.unreadable.map((record) => record.raw)]
        },
        MAX_RUNTIME_ENVIRONMENT_STORE_FILE_BYTES
      ).serialized,
      {
        // without fsync before the rename, a crash can publish the name over NUL-filled data
        durable: true,
        shouldPublish: () => {
          unchanged = isDeepStrictEqual(
            readEnvironmentStoreRecords(userDataPath, { recoverBlankStore: true }),
            onDisk
          )
          if (unchanged && onDisk.blankFile) {
            backUpBlankEnvironmentStore(userDataPath)
          }
          return unchanged
        }
      }
    )
  } catch (error) {
    if (error instanceof JsonStringifyByteLimitError) {
      throw new RuntimeEnvironmentStoreError(
        'runtime_error',
        `Could not write Quirky environments at ${path}; the store exceeds its durable capacity.`
      )
    }
    throw error
  }
  if (!unchanged) {
    throw new EnvironmentStoreConflictError()
  }
}
