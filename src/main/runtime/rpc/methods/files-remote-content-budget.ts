import { remoteRpcResultExceedsContentBudget } from '../../../../shared/remote-rpc-content-budget'
import type { DirEntry } from '../../../../shared/filesystem-entry-types'
import { dirListingTooLargeForRemoteMessage } from '../../../../shared/file-dir-page'

/** `maxBytes === undefined` means uncapped: local and in-process callers keep the full listing. */
export function assertDirListingWithinRemoteBudget(
  entries: DirEntry[],
  maxBytes: number | undefined
): DirEntry[] {
  if (maxBytes === undefined || !remoteRpcResultExceedsContentBudget(entries, maxBytes)) {
    return entries
  }
  throw new Error(dirListingTooLargeForRemoteMessage(entries.length))
}
