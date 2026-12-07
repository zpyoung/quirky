import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import { AVATAR_DIRECTORY, AVATAR_HOME_DIRECTORY } from '../../shared/avatar/avatar-home-paths'

export const AVATAR_HOME_NAME = 'Avatar'

/** The avatar's home: a folder workspace, never a git worktree. */
export type AvatarHome = {
  folderWorkspaceId: string
  workspaceKey: WorkspaceKey
  folderPath: string
}

/** Both spellings of the home folder workspace's id, from its workspace key; empty with no home. */
export function avatarHomeWorkspaceIds(homeWorkspaceKey: string | null): string[] {
  return homeWorkspaceKey?.startsWith('folder:')
    ? [homeWorkspaceKey.slice('folder:'.length), homeWorkspaceKey]
    : []
}

/** Whether a session location is the avatar's home, where only the avatar runs. */
export function isAvatarHomeLocation(
  homeWorkspaceKey: string | null,
  location: { workspaceKind: string; workspaceId: string }
): boolean {
  return (
    location.workspaceKind === 'folder' &&
    avatarHomeWorkspaceIds(homeWorkspaceKey).includes(location.workspaceId)
  )
}

/** The runtime calls `ensureAvatarHome` needs; `QuirkyRuntimeService` provides them. */
export type AvatarHomeRuntime = {
  listProjectGroups(): { id: string; parentPath?: string | null }[]
  createProjectGroup(input: {
    name: string
    parentPath: string
    createdFrom: 'manual'
  }): Promise<{ id: string }>
  listFolderWorkspaces(): { id: string; folderPath: string }[]
  createFolderWorkspace(input: {
    projectGroupId: string
    name: string
    folderPath: string
  }): Promise<{ id: string }>
}

/** Where the avatar's home folder lives inside a profile's storage directory. */
export function avatarHomePaths(profileDirectory: string): {
  parentPath: string
  folderPath: string
} {
  const parentPath = join(profileDirectory, AVATAR_DIRECTORY)
  return { parentPath, folderPath: join(parentPath, AVATAR_HOME_DIRECTORY) }
}

/**
 * Finds the avatar's home folder workspace in the profile directory, or creates the folder, its
 * project group and the workspace. Safe to call on every start.
 */
export async function ensureAvatarHome(
  runtime: AvatarHomeRuntime,
  profileDirectory: string
): Promise<AvatarHome> {
  const { parentPath, folderPath } = avatarHomePaths(profileDirectory)
  const home = (id: string): AvatarHome => ({
    folderWorkspaceId: id,
    workspaceKey: folderWorkspaceKey(id),
    folderPath
  })
  await mkdir(folderPath, { recursive: true })
  const existing = runtime.listFolderWorkspaces().find((entry) => entry.folderPath === folderPath)
  if (existing) {
    return home(existing.id)
  }
  const group =
    runtime.listProjectGroups().find((entry) => entry.parentPath === parentPath) ??
    (await runtime.createProjectGroup({
      name: AVATAR_HOME_NAME,
      parentPath,
      createdFrom: 'manual'
    }))
  const created = await runtime.createFolderWorkspace({
    projectGroupId: group.id,
    name: AVATAR_HOME_NAME,
    folderPath
  })
  return home(created.id)
}
