export const AVATAR_DIRECTORY = 'fork-avatar'
export const AVATAR_HOME_DIRECTORY = 'home'

function trimTrailingSlashes(path: string): string {
  return path.replace(/\/+$/, '')
}

/** Whether a folder workspace path is the avatar's home, which the avatar's own pane covers. */
export function isAvatarHomeFolderPath(folderPath: string | null | undefined): boolean {
  return (
    !!folderPath &&
    trimTrailingSlashes(folderPath).endsWith(`/${AVATAR_DIRECTORY}/${AVATAR_HOME_DIRECTORY}`)
  )
}

/** Whether a project group's parent path is the directory that holds only the avatar's home. */
export function isAvatarHomeGroupPath(parentPath: string | null | undefined): boolean {
  return !!parentPath && trimTrailingSlashes(parentPath).endsWith(`/${AVATAR_DIRECTORY}`)
}

/** Drops the avatar's home folder workspaces from a list built for display. */
export function withoutAvatarHomeFolders<T extends { folderPath: string }>(
  folderWorkspaces: readonly T[]
): readonly T[] {
  return folderWorkspaces.filter((folder) => !isAvatarHomeFolderPath(folder.folderPath))
}

/** Drops the avatar's home project group from a list built for display. */
export function withoutAvatarHomeGroups<T extends { parentPath: string | null }>(
  projectGroups: readonly T[]
): readonly T[] {
  return projectGroups.filter((group) => !isAvatarHomeGroupPath(group.parentPath))
}
