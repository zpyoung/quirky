import { listEnvironments } from '../../../shared/runtime-environment-store'

/** Every server id still saved; null when the registry can't prove which servers were removed, so
 *  callers must not clean anything up. */
export function readSavedRuntimeEnvironmentIds(userDataPath: string): Set<string> | null {
  try {
    // A missing or unreadable registry reads as "no servers", which proves nothing was removed.
    return new Set(
      listEnvironments(userDataPath, { requireStoreFile: true }).map(
        (environment) => environment.id
      )
    )
  } catch {
    return null
  }
}
