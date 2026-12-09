import type { ManagedRuntime, ManagedRuntimePin } from './managed-runtime-release'

const REFRESH_MS = 60 * 60_000
const FAILED_LOOKUP_BACKOFF_MS = 5 * 60_000

/** Follows a published latest release, looked up at most hourly. A failed or empty lookup keeps the
 *  last known release and waits five minutes before asking again. */
export function followLatestRelease(
  fetchLatest: (signal?: AbortSignal) => Promise<ManagedRuntimePin | null>
): Required<Pick<ManagedRuntime, 'pin' | 'refreshPin'>> {
  let latest: ManagedRuntimePin | null = null
  let nextLookupAt = 0
  let lookup: Promise<void> | null = null
  return {
    pin: () => latest,
    refreshPin: async (signal) => {
      if (Date.now() < nextLookupAt) {
        return
      }
      lookup ??= fetchLatest(signal)
        .then((pin) => {
          latest = pin ?? latest
          nextLookupAt = Date.now() + (pin ? REFRESH_MS : FAILED_LOOKUP_BACKOFF_MS)
        })
        .catch((error: unknown) => {
          nextLookupAt = Date.now() + FAILED_LOOKUP_BACKOFF_MS
          throw error
        })
        .finally(() => {
          lookup = null
        })
      await lookup
    }
  }
}
