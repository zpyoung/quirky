import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'

export type ResolvedSnapshotWorkspace = {
  kind: 'git' | 'folder'
  path: string
  remote: boolean
} | null

export type SnapshotWorkspaceSources = {
  store: Pick<Store, 'getFolderWorkspace'>
  runtime: Pick<QuirkyRuntimeService, 'showTerminalWorkspaceLaunchScope'>
}

/** Finds where a workspace lives from the owning host's own records, never from a caller's path. */
export function snapshotWorkspaceResolver(
  store: SnapshotWorkspaceSources['store'],
  runtime: SnapshotWorkspaceSources['runtime']
): (workspaceId: string) => Promise<ResolvedSnapshotWorkspace> {
  return async (workspaceId) => {
    if (workspaceId.startsWith('folder:')) {
      const folder = store.getFolderWorkspace(workspaceId.slice('folder:'.length))
      return folder
        ? { kind: 'folder', path: folder.folderPath, remote: !!folder.connectionId }
        : null
    }
    if (workspaceId.startsWith('worktree:')) {
      const worktreeId = workspaceId.slice('worktree:'.length)
      try {
        const scope = await runtime.showTerminalWorkspaceLaunchScope(`id:${worktreeId}`)
        return { kind: 'git', path: scope.path, remote: !!scope.connectionId }
      } catch {
        return null
      }
    }
    return null
  }
}
