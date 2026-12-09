export const AVATAR_DIRECTORY = 'fork-avatar'
export const AVATAR_HOME_DIRECTORY = 'home'
/** Bot homes live one folder each under this directory, beside the avatar's. */
export const BOTS_HOME_DIRECTORY = 'fork-bots'

function trimTrailingSlashes(path: string): string {
  return path.replace(/\/+$/, '')
}

/** Whether a folder workspace path is a bot's home, which the Bots section covers. */
export function isBotHomeFolderPath(folderPath: string | null | undefined): boolean {
  return !!folderPath && /\/fork-bots\/homes\/[^/]+$/.test(trimTrailingSlashes(folderPath))
}

/**
 * Whether a folder workspace path is the avatar's home or a bot's, which their own panes cover
 * rather than the worktree list.
 */
export function isAvatarHomeFolderPath(folderPath: string | null | undefined): boolean {
  return (
    !!folderPath &&
    (trimTrailingSlashes(folderPath).endsWith(`/${AVATAR_DIRECTORY}/${AVATAR_HOME_DIRECTORY}`) ||
      isBotHomeFolderPath(folderPath))
  )
}

/** Whether a project group's parent path holds only the avatar's home, or only bot homes. */
export function isAvatarHomeGroupPath(parentPath: string | null | undefined): boolean {
  if (!parentPath) {
    return false
  }
  const path = trimTrailingSlashes(parentPath)
  return path.endsWith(`/${AVATAR_DIRECTORY}`) || path.endsWith(`/${BOTS_HOME_DIRECTORY}/homes`)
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
