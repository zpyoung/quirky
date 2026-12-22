import { posix } from 'node:path'

/**
 * Resolve a Git metadata pointer (a `.git` gitfile payload or a `commondir`) against the directory
 * that holds it. Returns null only for an empty pointer.
 */
export function resolveGitMetadataPath(basePath: string, rawPath: string): string | null {
  const value = rawPath.trim()
  if (!value) {
    return null
  }
  return posix.isAbsolute(value) ? value : posix.resolve(basePath, value)
}

/**
 * The spelling of a worktree *directory* to reopen.
 *
 * A directory is not a pointer: `resolveGitMetadataPath` trims because a gitfile payload carries a
 * trailing newline, but a directory name may legally begin or end with whitespace on POSIX, so the
 * caller's spelling is kept whenever the resolver only trimmed it.
 */
export function resolveWorktreeHostPath(worktreePath: string): string | null {
  const resolved = resolveGitMetadataPath('', worktreePath)
  return resolved === worktreePath.trim() ? worktreePath : resolved
}
