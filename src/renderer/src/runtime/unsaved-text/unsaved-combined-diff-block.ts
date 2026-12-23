import { useAppStore } from '@/store'
import {
  batchUnsavedTextItems,
  type UnsavedTextOpenFilesResult
} from '../../../../shared/unsaved-text/unsaved-text-protocol'
import { unsavedCombinedDiffRootsByHost } from './unsaved-editor-files'

const draftsOn = (host: string) =>
  unsavedCombinedDiffRootsByHost(useAppStore.getState()).get(host) ?? []

/**
 * Asks the host which unsaved combined diffs share files with the workspace. The returned check
 * answers for the drafts held when it is called, or is null once the host let the request go.
 */
export async function findBlockingCombinedDiffs(
  host: string,
  workspaceId: string,
  openFolders: (folders: string[]) => Promise<UnsavedTextOpenFilesResult>
): Promise<(() => boolean) | null> {
  const asked = new Set<string>()
  const overlapping = new Set<string>()
  // Why a loop: a draft can be typed in another folder while the host is being asked.
  for (;;) {
    const folders = [...new Set(draftsOn(host).map((draft) => draft.rootPath))].filter(
      (folder) => !asked.has(folder)
    )
    if (folders.length === 0) {
      break
    }
    for (const batch of batchUnsavedTextItems(folders, (folder) => folder.length)) {
      const result = await openFolders(batch)
      if (!result.accepted) {
        return null
      }
      batch.forEach((folder) => asked.add(folder))
      result.overlapping?.forEach((folder) => overlapping.add(folder))
    }
  }
  // Why the id too: an older host names no overlapping folders.
  return () =>
    draftsOn(host).some(
      (draft) => draft.worktreeId === workspaceId || overlapping.has(draft.rootPath)
    )
}
