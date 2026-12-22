import {
  isRuntimePathAbsolute,
  collapseRuntimePathSlashes,
  resolveRuntimePath
} from '../cross-platform-path'
import type { Repo } from '../repo-types'

export function isRuntimePathAbsoluteForRepo(layoutPath: string): boolean {
  return isRuntimePathAbsolute(layoutPath)
}

export function resolveWorkspaceLayoutPath(repoPath: string, layoutPath: string): string {
  return isRuntimePathAbsoluteForRepo(layoutPath)
    ? collapseRuntimePathSlashes(layoutPath)
    : resolveRuntimePath(repoPath, layoutPath)
}

/**
 * Why: the per-project worktree base (#1846) is an explicit statement that a
 * directory holds this project's workspaces, so it outranks the path
 * heuristics that classify directories on their name alone (#15232).
 */
export function resolveConfiguredWorktreeBasePaths(
  repo: Pick<Repo, 'path' | 'worktreeBasePath'> | undefined
): string[] {
  const configured = repo?.worktreeBasePath?.trim()
  if (!repo || !configured) {
    return []
  }
  const runtimeBase = configured
  return [resolveWorkspaceLayoutPath(repo.path, runtimeBase)]
}
