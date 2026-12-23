import type { Context } from '@quirky/plugin-sdk'

export type MemberCatalog = Awaited<ReturnType<Context['projects']['catalog']>>

type MemberScope = { workspaceId: string; repoId?: string | null; isFolder: boolean }

export function workspaceIdentity(workspaceId: string): string {
  return workspaceId.replace(/^(worktree|folder):/, '')
}

/** Resolves a member only within the plugin's granted catalog; undefined supports older hosts. */
export function memberProjectKey(
  catalog: MemberCatalog | null | undefined,
  fallback: string,
  member: MemberScope
): string | null {
  if (catalog === undefined) {
    return fallback
  }
  if (!catalog) {
    return null
  }
  const workspaceId = workspaceIdentity(member.workspaceId)
  if (member.isFolder) {
    const folderKey = `folder:${workspaceId}`
    return catalog.folders.some((folder) => folder.id === workspaceId) &&
      catalog.approved.includes(folderKey)
      ? folderKey
      : catalog.approved.includes(fallback)
        ? fallback
        : null
  }
  const tree = catalog.worktrees.find((item) => workspaceIdentity(item.id) === workspaceId)
  const repoId = tree?.repoId ?? member.repoId
  if (!repoId) {
    return catalog.approved.includes(fallback) ? fallback : null
  }
  const owners = catalog.projects.filter(
    (project) =>
      project.sourceRepoIds.includes(repoId) &&
      catalog.approved.includes(`project:${project.id}`) &&
      (!tree?.projectId || project.id === tree.projectId)
  )
  const current = owners.find((project) => `project:${project.id}` === fallback)
  const owner = current ?? (owners.length === 1 ? owners[0] : undefined)
  return owner ? `project:${owner.id}` : null
}
