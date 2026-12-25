import type { ProjectCatalog } from '@quirky/plugin-sdk'

/** The repository or folder a map belongs to, and one workspace of it. */
export type WorkspaceMember = {
  workspaceId: string
  memberKey: string
  kind: 'git' | 'folder'
}

/** The ID that the host's file calls and catalog use. */
export const bareWorkspaceId = (workspaceId: string) =>
  workspaceId.replace(/^(worktree|folder):/, '')

/** Null covers a workspace that is gone, in another project or not granted, without saying which. */
export function resolveWorkspace(
  catalog: ProjectCatalog,
  projectKey: string,
  workspaceId: string
): WorkspaceMember | null {
  if (!catalog.approved.includes(projectKey)) {
    return null
  }
  const id = bareWorkspaceId(workspaceId)
  if (projectKey.startsWith('folder:')) {
    return projectKey === `folder:${id}` && catalog.folders.some((folder) => folder.id === id)
      ? { workspaceId: projectKey, memberKey: id, kind: 'folder' }
      : null
  }
  const tree = catalog.worktrees.find((row) => row.id === id)
  return tree &&
    (tree.projectId === null || `project:${tree.projectId}` === projectKey) &&
    memberKeys(catalog, projectKey).includes(tree.repoId)
    ? { workspaceId: `worktree:${id}`, memberKey: tree.repoId, kind: 'git' }
    : null
}

export function memberKeys(catalog: ProjectCatalog, projectKey: string): string[] {
  if (!catalog.approved.includes(projectKey)) {
    return []
  }
  if (projectKey.startsWith('folder:')) {
    const id = projectKey.slice('folder:'.length)
    return catalog.folders.some((folder) => folder.id === id) ? [id] : []
  }
  return catalog.projects.find(({ id }) => projectKey === `project:${id}`)?.sourceRepoIds ?? []
}
