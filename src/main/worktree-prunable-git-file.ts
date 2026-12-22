import { basename } from 'node:path'
import { isENOENT } from './ipc/filesystem-path-containment'
import type { GitWorktreeInfo } from '../shared/worktree/types'
import { getLocalWorktreePathAccess } from './local-worktree-filesystem'

/** Registration cleanup must never reinterpret a malformed .git row as its parent checkout. */
export async function isPrunableGitFileWorktree(worktree: GitWorktreeInfo): Promise<boolean> {
  if (
    worktree.prunable !== true ||
    worktree.isMainWorktree ||
    worktree.isBare ||
    worktree.locked ||
    !worktree.branch.startsWith('refs/heads/') ||
    worktree.branch === 'refs/heads/' ||
    !worktree.head ||
    basename(worktree.path) !== '.git'
  ) {
    return false
  }
  const access = getLocalWorktreePathAccess()
  const entry = await access.statPath(worktree.path).catch((error: unknown) => {
    // A vanished marker leaves missing-path recovery to its existing stricter gate.
    if (isENOENT(error)) {
      return null
    }
    throw error
  })
  if (!entry || typeof entry !== 'object') {
    return false
  }
  return (
    ('type' in entry && entry.type === 'file') ||
    ('isFile' in entry && typeof entry.isFile === 'function' && entry.isFile() === true)
  )
}
