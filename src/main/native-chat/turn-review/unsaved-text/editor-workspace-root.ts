import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import type { Store } from '../../../persistence'

/** The folder behind the id a window's editor tabs carry, or null when unknown. */
export function editorWorkspaceRootIn(
  store: Partial<Pick<Store, 'getFolderWorkspace'>> | null,
  workspaceId: string
): string | null {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    return store?.getFolderWorkspace?.(scope.folderWorkspaceId)?.folderPath ?? null
  }
  return splitWorktreeIdForFilesystem(scope?.worktreeId ?? workspaceId)?.worktreePath ?? null
}
