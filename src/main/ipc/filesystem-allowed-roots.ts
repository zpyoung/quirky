import { isAbsolute, resolve } from 'node:path'
import type { RuntimeStore } from '../runtime/runtime-store-contract'
import { computeWorkspaceRoot, getWorktreePathSettings } from './worktree-logic'
import { isPathInsideOrEqual } from '../../shared/cross-platform-path'
import {
  buildProjectGroupChildIndex,
  collectProjectGroupSubtreeIds,
  type ProjectGroupChildIndex
} from '../../shared/project-groups'
import type { FolderWorkspace } from '../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../shared/project-group-types'
import type { Repo } from '../../shared/repo-types'
import { hasRemoteFilesystemOwner } from './remote-filesystem-owner'

type FolderScopeStore = Pick<RuntimeStore, 'getRepos'> &
  Partial<Pick<RuntimeStore, 'getProjectGroups' | 'getFolderWorkspaces'>>

function filterLocalRepos(repos: readonly Repo[]): Repo[] {
  return repos.filter((repo) => !hasRemoteFilesystemOwner(repo))
}

export function getLocalRepos(store: RuntimeStore) {
  return filterLocalRepos(store.getRepos())
}

function isRemoteOnlyFolderScope(
  folderPath: string,
  projectGroupId: string,
  hasRemoteOwner: boolean,
  childGroupIndex: ProjectGroupChildIndex,
  repos: readonly Repo[]
): boolean {
  if (hasRemoteOwner) {
    return true
  }
  const groupIds = collectProjectGroupSubtreeIds(childGroupIndex, projectGroupId)
  let hasRemoteCandidate = false
  for (const repo of repos) {
    if (
      (typeof repo.projectGroupId === 'string' && groupIds.has(repo.projectGroupId)) ||
      isPathInsideOrEqual(folderPath, repo.path)
    ) {
      // One local candidate settles the scope without scanning the remaining repositories.
      if (!hasRemoteFilesystemOwner(repo)) {
        return false
      }
      hasRemoteCandidate = true
    }
  }
  return hasRemoteCandidate
}

/**
 * Deliberately stricter than `resolveFolderWorkspaceHost`, which lets the workspace's own
 * `executionHostId` pin win: a workspace pinned `local` under a group carrying only a legacy
 * `connectionId` dispatches locally but is denied here. Letting the pin win would hand out a root
 * the store refuses today, so authorization keeps the fail-closed read of either field.
 */
function hasRemoteFolderWorkspaceOwner(
  workspace: FolderWorkspace,
  projectGroups: readonly ProjectGroup[]
): boolean {
  const group = projectGroups.find((group) => group.id === workspace.projectGroupId)
  return hasRemoteFilesystemOwner({
    connectionId: workspace.connectionId ?? group?.connectionId,
    executionHostId: workspace.executionHostId ?? group?.executionHostId
  })
}

function getLocalFolderScopeRoots(store: RuntimeStore, repos: readonly Repo[]): string[] {
  const scopeStore = store as FolderScopeStore
  // Why: many filesystem tests use narrow RuntimeStore doubles; folder scopes are additive.
  const projectGroups = scopeStore.getProjectGroups?.() ?? []
  const childGroupIndex = buildProjectGroupChildIndex(projectGroups)
  const roots: string[] = []
  for (const group of projectGroups) {
    if (
      group.parentPath &&
      !isRemoteOnlyFolderScope(
        group.parentPath,
        group.id,
        hasRemoteFilesystemOwner(group),
        childGroupIndex,
        repos
      )
    ) {
      roots.push(resolve(group.parentPath))
    }
  }
  for (const workspace of scopeStore.getFolderWorkspaces?.() ?? []) {
    if (
      !isRemoteOnlyFolderScope(
        workspace.folderPath,
        workspace.projectGroupId,
        hasRemoteFolderWorkspaceOwner(workspace, projectGroups),
        childGroupIndex,
        repos
      )
    ) {
      roots.push(resolve(workspace.folderPath))
    }
  }
  return roots
}

/**
 * The allowed root a `workspaceDir` with no local repo to anchor it may contribute, or `null`.
 * Only an absolute one: resolving a relative name would authorize a tree under the main-process cwd.
 */
export function resolveUnanchoredWorkspaceRoot(workspaceDir: string): string | null {
  return isAbsolute(workspaceDir) ? resolve(workspaceDir) : null
}

export function getAllowedRoots(store: RuntimeStore): string[] {
  // Why one read: `getRepos` rehydrates every repo, and this runs twice per filesystem IPC.
  const repos = store.getRepos()
  const localRepos = filterLocalRepos(repos)
  const settings = store.getSettings()
  const roots = [
    ...localRepos.map((repo) => resolve(repo.path)),
    ...getLocalFolderScopeRoots(store, repos)
  ]
  if (settings.workspaceDir) {
    if (localRepos.length === 0) {
      const unanchoredRoot = resolveUnanchoredWorkspaceRoot(settings.workspaceDir)
      if (unanchoredRoot) {
        roots.push(unanchoredRoot)
      }
    } else {
      for (const repo of localRepos) {
        roots.push(
          resolve(computeWorkspaceRoot(repo.path, getWorktreePathSettings(repo, settings)))
        )
      }
    }
  }
  return roots
}
