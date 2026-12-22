import { getLocalWorktreePathAccess, removeLocalWorktreePath } from './local-worktree-filesystem'
import {
  canSafelyRemoveOrphanedWorktreeDirectory,
  isWorktreePathMissing,
  ORPHANED_WORKTREE_DIRECTORY_MESSAGE
} from './worktree-removal-safety'
import { CLIENT_REMOVAL_HOME } from './worktree-removal-home-guard'

export async function cleanupLocalOrphanedWorktreeDirectory(
  repoPath: string,
  path: string,
  closeWatchers: (path: string) => Promise<void>
): Promise<void> {
  const access = getLocalWorktreePathAccess()
  if (
    await canSafelyRemoveOrphanedWorktreeDirectory(
      path,
      repoPath,
      CLIENT_REMOVAL_HOME,
      access.statPath,
      access.readPath
    )
  ) {
    await closeWatchers(path)
    await removeLocalWorktreePath(path).catch(() => {})
  } else {
    console.warn(`[worktrees] Refusing recursive cleanup for unproven worktree directory: ${path}`)
  }
  if (!(await isWorktreePathMissing(path, access.statPath))) {
    throw new Error(ORPHANED_WORKTREE_DIRECTORY_MESSAGE)
  }
}
