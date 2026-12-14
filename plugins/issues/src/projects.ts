export type ProjectCatalog = {
  projects: { id: string; displayName: string; sourceRepoIds: string[] }[]
  worktrees: { id: string; repoId: string; projectId?: string | null }[]
  folders: { id: string; name: string; projectGroupId: string | null }[]
  groups: { id: string; name: string; parentGroupId: string | null }[]
  repos: { id: string; projectGroupId: string | null }[]
  detached?: string[]
}

export type WorkspaceKey = `folder:${string}` | `worktree:${string}`

export function folderWorkspaceKey(id: string): WorkspaceKey {
  return `folder:${id}`
}

export function parseWorkspaceKey(value: string) {
  if (value.startsWith('worktree:') && value.length > 9) {
    return { type: 'worktree', worktreeId: value.slice(9) } as const
  }
  if (value.startsWith('folder:') && value.length > 7) {
    return { type: 'folder', folderWorkspaceId: value.slice(7) } as const
  }
  return null
}

export function isWorkspaceKey(value: string): value is WorkspaceKey {
  return parseWorkspaceKey(value) !== null
}
