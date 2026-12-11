import { translate } from '@/i18n/i18n'
import { findIndexedFolderWorkspaceOwner } from '@/lib/worktree-runtime-owner-index'
import { useAppStore } from '@/store'
import { isBotHomeFolderPath } from '../../../../../shared/avatar/avatar-home-paths'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace-scope'

export function useBotComposerPermissionLabel(
  worktreeId: string | undefined,
  runtimeEnvironmentId: string | null
): string | undefined {
  const scope = worktreeId === undefined ? null : parseWorkspaceKey(worktreeId)
  const folderId = scope?.type === 'folder' ? scope.folderWorkspaceId : undefined
  const botHome = useAppStore((state) => {
    if (folderId === undefined) {
      return false
    }
    const hostId =
      runtimeEnvironmentId === null
        ? LOCAL_EXECUTION_HOST_ID
        : toRuntimeExecutionHostId(runtimeEnvironmentId)
    const folder = findIndexedFolderWorkspaceOwner(state.folderWorkspaces, folderId, hostId)
    return isBotHomeFolderPath(folder?.folderPath)
  })
  return botHome ? translate('components.avatar.bots.restrictedTools', 'Bot tools only') : undefined
}
