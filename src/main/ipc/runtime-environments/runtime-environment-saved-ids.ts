import { readEnvironmentStoreRecords } from '../../../shared/runtime-environment-store-records'

/** Every server id still saved, including newer-format and overlay-hidden ones; null when the
 *  registry can't prove which servers were removed, so callers must not clean anything up.
 *  `requireStoreFile: false` reads a never-written registry as saving nothing. */
export function readSavedRuntimeEnvironmentIds(
  userDataPath: string,
  { requireStoreFile = true }: { requireStoreFile?: boolean } = {}
): Set<string> | null {
  try {
    // raw records, not the listing: newer-format and overlay-hidden servers are still saved
    const records = readEnvironmentStoreRecords(userDataPath, { requireStoreFile })
    if (records.unreadable.some((record) => record.id === undefined)) {
      return null
    }
    return new Set([
      ...records.environments.map((environment) => environment.id),
      ...records.unreadable.map((record) => record.id ?? '')
    ])
  } catch {
    return null
  }
}
