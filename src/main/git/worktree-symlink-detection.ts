import { lstat } from 'node:fs/promises'
import { resolve } from 'node:path'

// Why this is a leaf module rather than part of ipc/worktree-symlinks: status
// and review-creation need only the read-only "is this a symlink" question, and
// importing the materialization module would pull APFS cloning — and its
// child_process dependency — into their graph.

export type SafeRelativePathResult = { safe: true; rel: string } | { safe: false }

export function getSafeRelativePath(rawPath: string): SafeRelativePathResult {
  const segments = rawPath
    .trim()
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.')
  if (segments.length === 0 || segments.includes('..')) {
    return { safe: false }
  }
  // Why: callers match `rel` against git's output, which never spells `./x`, `x/` or `a//b`.
  return { safe: true, rel: segments.join('/') }
}

export async function findExistingWorktreeSymlinkPaths(
  worktreePath: string,
  paths: readonly string[]
): Promise<string[]> {
  const symlinkPaths: string[] = []
  for (const rawPath of paths) {
    const safePath = getSafeRelativePath(rawPath)
    if (!safePath.safe) {
      continue
    }
    try {
      if ((await lstat(resolve(worktreePath, safePath.rel))).isSymbolicLink()) {
        symlinkPaths.push(safePath.rel)
      }
    } catch {
      // Why: only a positively identified symlink may bypass dirty preflight.
    }
  }
  return symlinkPaths
}
