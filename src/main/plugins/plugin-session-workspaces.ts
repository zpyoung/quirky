import { join } from 'node:path'

/** The workspaces one approved project grants, by raw worktree and folder workspace id. */
export type ProjectWorkspaces = { worktreeIds: string[]; folderIds: string[] }

export type SessionWorkspace =
  | { kind: 'worktree'; id: string }
  | { kind: 'folder'; id: string }
  | { kind: 'plugin-folder'; name: string }

/** Accepts a raw id or its `worktree:` / `folder:` key. */
export function rawWorkspaceId(workspaceId: string): string {
  return workspaceId.replace(/^(worktree|folder):/, '')
}

/** A workspace the project grants or the plugin owns; null for anything else. */
export function sessionWorkspace(
  pluginKey: string,
  workspaceId: string,
  scope: ProjectWorkspaces
): SessionWorkspace | null {
  const ownedPrefix = `${pluginKey}:folder:`
  if (workspaceId.startsWith(ownedPrefix)) {
    const name = workspaceId.slice(ownedPrefix.length)
    return name && name !== '.' && name !== '..' && !name.includes('/')
      ? { kind: 'plugin-folder', name }
      : null
  }
  const id = rawWorkspaceId(workspaceId)
  if (!workspaceId.startsWith('folder:') && scope.worktreeIds.includes(id)) {
    return { kind: 'worktree', id }
  }
  if (!workspaceId.startsWith('worktree:') && scope.folderIds.includes(id)) {
    return { kind: 'folder', id }
  }
  return null
}

/** The one root every host-created plugin folder lives under. */
export function pluginFolderRoot(profileDirectory: string, pluginKey: string): string {
  return join(profileDirectory, 'plugin-workspaces', pluginKey)
}

export function pluginFolderPath(
  profileDirectory: string,
  pluginKey: string,
  name: string
): string {
  return join(pluginFolderRoot(profileDirectory, pluginKey), name)
}
