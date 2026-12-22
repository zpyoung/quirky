import type { Worktree } from '../../../shared/worktree/types'

export function isNestedWorktreePath(parentPath: string, childPath: string): boolean {
  return childPath.startsWith(`${parentPath.replace(/\/+$/, '')}/`)
}

export function getNestedWorktreeExcludePaths(
  worktreeId: string,
  worktreePath: string,
  repoWorktrees: readonly Worktree[]
): string[] {
  return repoWorktrees
    .filter(
      (worktree) => worktree.id !== worktreeId && isNestedWorktreePath(worktreePath, worktree.path)
    )
    .map((worktree) => worktree.path)
    .sort()
}
