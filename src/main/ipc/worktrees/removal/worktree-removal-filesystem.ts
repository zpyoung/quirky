import { getLocalWorktreePathAccess } from '../../../local-worktree-filesystem'
import { isWorktreePathMissing } from '../../../worktree-removal-safety'

export async function isAlreadyRemovedWorktreePath(worktreePath: string): Promise<boolean> {
  return isWorktreePathMissing(worktreePath, getLocalWorktreePathAccess().statPath)
}
