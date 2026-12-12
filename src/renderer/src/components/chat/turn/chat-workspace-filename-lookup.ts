import {
  captureFileExplorerOperationGuard,
  getFileExplorerOperationOwner
} from '@/components/right-sidebar/file-explorer-operation-owner'
import { listRuntimeFiles, searchRuntimeFilePaths } from '@/runtime/runtime-file-search-client'

/** One more than the matches the lookup will weigh, so a full page reads as "there may be more". */
const LOOKUP_LIMIT = 64

export type ChatFilenameLookupScope = {
  worktreeId: string
  worktreePath: string
  /** The environment the chat's tab runs on, which must be the one that owns the workspace. */
  runtimeEnvironmentId: string | null
}

function isInsideWorkspace(relativePath: string): boolean {
  return (
    relativePath !== '' &&
    !relativePath.startsWith('/') &&
    !relativePath.includes('\\') &&
    !relativePath.split('/').includes('..')
  )
}

/**
 * The workspace-relative path of the one file named exactly `name` in the chat's own workspace,
 * or null when there is none, several, a page too full to tell, or the owner cannot be verified.
 * It asks only the host that owns the workspace, through the same route the File Explorer uses,
 * and never falls back to this machine or another host.
 */
export async function findUniqueWorkspaceFileByName(
  scope: ChatFilenameLookupScope,
  name: string
): Promise<string | null> {
  try {
    const owner = getFileExplorerOperationOwner(scope.worktreeId)
    const ownerEnvironment = owner.kind === 'runtime' ? owner.environmentId : null
    if (owner.kind === 'unresolved' || ownerEnvironment !== scope.runtimeEnvironmentId) {
      return null
    }
    const guard = captureFileExplorerOperationGuard(scope.worktreeId, owner)
    const { target, connectionId } = guard.route
    const context = {
      ...guard.route,
      worktreeId: scope.worktreeId,
      worktreePath: scope.worktreePath
    }
    const listed =
      target.kind === 'environment' || connectionId
        ? await searchRuntimeFilePaths(context, {
            query: name,
            limit: LOOKUP_LIMIT,
            includeIgnored: false,
            allowLegacyIncludeIgnored: true,
            followSymlinks: false
          })
        : await listRuntimeFiles(context, {
            rootPath: scope.worktreePath,
            nameFilter: name,
            maxResults: LOOKUP_LIMIT,
            includeIgnored: false,
            allowLegacyIncludeIgnored: true,
            followSymlinks: false
          }).then((files) => ({ files, truncated: files.length >= LOOKUP_LIMIT }))
    guard.assertCurrent()
    const matches = listed.files.filter(
      (file) => isInsideWorkspace(file) && file.split('/').at(-1) === name
    )
    const [only] = matches
    return matches.length === 1 && !listed.truncated && only !== undefined ? only : null
  } catch {
    return null
  }
}
