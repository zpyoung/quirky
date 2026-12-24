import { isFolderRepo } from '../../shared/repo-kind'
import type { Store } from '../persistence'
import {
  inferFolderWorkspacePathConnection,
  resolveFolderWorkspaceStatusPath
} from '../project-groups/folder-workspace-path-status'
import { resolveWorktreeLaunchHost } from '../runtime/worktree-launch-host-repo'

export type ResolvedSnapshotWorkspace = {
  kind: 'git' | 'folder'
  path: string
  remote: boolean
} | null

export type SnapshotWorkspaceSources = {
  store: Pick<Store, 'getFolderWorkspaces' | 'getProjectGroups' | 'getRepos'>
  runtime: {
    showManagedWorktree: (
      selector: string
    ) => Promise<{ path: string; repoId: string; hostId?: string | null }>
  }
}

/** Finds where a workspace lives from the owning host's own records, never from a caller's path. */
export function snapshotWorkspaceResolver(
  store: SnapshotWorkspaceSources['store'],
  runtime: SnapshotWorkspaceSources['runtime']
): (workspaceId: string) => Promise<ResolvedSnapshotWorkspace> {
  return async (workspaceId) => {
    try {
      const repos = store.getRepos()
      if (workspaceId.startsWith('folder:')) {
        const folder = resolveFolderWorkspaceStatusPath({
          store,
          request: {
            scope: 'folder-workspace',
            folderWorkspaceId: workspaceId.slice('folder:'.length)
          }
        })
        const projectGroups = store.getProjectGroups()
        const { kind } = inferFolderWorkspacePathConnection({ ...folder, projectGroups, repos })
        return { kind: 'folder', path: folder.folderPath, remote: kind !== 'local' }
      }
      if (workspaceId.startsWith('worktree:')) {
        // Not the terminal launch scope: resolving that adds and fetches a fork's Git remote.
        const worktree = await runtime.showManagedWorktree(
          `id:${workspaceId.slice('worktree:'.length)}`
        )
        const host = resolveWorktreeLaunchHost(repos, worktree)
        return host.kind === 'ambiguous'
          ? null
          : {
              kind: host.repo && isFolderRepo(host.repo) ? 'folder' : 'git',
              path: worktree.path,
              remote: !!host.connectionId
            }
      }
      return null
    } catch {
      return null
    }
  }
}
