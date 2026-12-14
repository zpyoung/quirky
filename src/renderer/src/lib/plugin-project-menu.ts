import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { getProjectIdentityKey } from '../../../shared/project-host-setup-projection'
import type { FolderWorkspace } from '../../../shared/folder-workspace-types'
import type { Repo } from '../../../shared/repo-types'
import type { ProjectGroup } from '../../../shared/project-group-types'

type Catalog = {
  repos: readonly Pick<
    Repo,
    | 'id'
    | 'projectGroupId'
    | 'executionHostId'
    | 'connectionId'
    | 'upstream'
    | 'repoIcon'
    | 'gitRemoteIdentity'
  >[]
  folderWorkspaces: readonly Pick<FolderWorkspace, 'id' | 'projectGroupId' | 'executionHostId'>[]
  projectGroups: readonly Pick<ProjectGroup, 'id' | 'parentGroupId' | 'executionHostId'>[]
}

export function localProjectKey(repo: Catalog['repos'][number]) {
  return getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    ? `project:${getProjectIdentityKey(repo)}`
    : undefined
}

// Recompute membership at selection. Only the group ID crosses into the panel,
// which resolves its own current subset through the owner's filtered catalog.
export function hasPluginGroupMember(
  catalog: Catalog,
  groupId: string,
  grants: readonly string[] | undefined
): boolean {
  if (!grants?.length) {
    return false
  }
  const local = catalog.projectGroups.filter(
    (g) => !g.executionHostId || g.executionHostId === LOCAL_EXECUTION_HOST_ID
  )
  if (!local.some((g) => g.id === groupId)) {
    return false
  }
  const members = new Set([groupId])
  const pending = [groupId]
  while (pending.length) {
    const next = pending.pop()
    for (const group of local) {
      if (group.parentGroupId === next && !members.has(group.id)) {
        pending.push(group.id)
        members.add(group.id)
      }
    }
  }
  const approved = new Set(grants)
  return (
    catalog.repos.some((repo) => {
      if (!repo.projectGroupId || !members.has(repo.projectGroupId)) {
        return false
      }
      const key = localProjectKey(repo)
      return key !== undefined && approved.has(key)
    }) ||
    catalog.folderWorkspaces.some(
      (folder) =>
        (!folder.executionHostId || folder.executionHostId === LOCAL_EXECUTION_HOST_ID) &&
        members.has(folder.projectGroupId) &&
        approved.has(`folder:${folder.id}`)
    )
  )
}
