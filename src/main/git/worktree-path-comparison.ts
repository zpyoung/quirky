import { posix } from 'node:path'
import { foldDarwinPrivateTmp } from '../../shared/cross-platform-path'

/**
 * Normalize a worktree path for comparison/keying. Case is preserved: folding a case-sensitive
 * filesystem merges two real checkouts into one row — enough for `removeWorktree` to pick the twin
 * and delete its branch.
 */
export function canonicalWorktreePath(pathValue: string, platform = process.platform): string {
  // Why: macOS git reports a `/tmp` checkout as `/private/tmp`, the same directory.
  return foldDarwinPrivateTmp(posix.normalize(posix.resolve(pathValue)), platform)
}

export function areWorktreePathsEqual(
  leftPath: string,
  rightPath: string,
  platform = process.platform
): boolean {
  // Why: resolving would give a relative row the cwd and match it to an unrelated absolute path.
  return (
    looksLikePosixAbsolutePath(leftPath) === looksLikePosixAbsolutePath(rightPath) &&
    canonicalWorktreePath(leftPath, platform) === canonicalWorktreePath(rightPath, platform)
  )
}

export function dedupeWorktreesByPath<T extends { path: string }>(
  worktrees: readonly T[],
  platform = process.platform
): T[] {
  // Why: large Git/relay listings key each absolute path once, keeping the first row under
  // `areWorktreePathsEqual`; only relative rows, whose flavor depends on the peer, compare pairwise.
  const unique: T[] = []
  const posixKeys = new Set<string>()
  const relativePaths: string[] = []
  const matchesAny = (paths: string[], pathValue: string): boolean =>
    paths.some((existing) => areWorktreePathsEqual(existing, pathValue, platform))

  for (const worktree of worktrees) {
    const pathValue = worktree.path
    if (looksLikePosixAbsolutePath(pathValue)) {
      const key = canonicalWorktreePath(pathValue, platform)
      if (!posixKeys.has(key)) {
        posixKeys.add(key)
        unique.push(worktree)
      }
      continue
    }
    if (!matchesAny(relativePaths, pathValue)) {
      relativePaths.push(pathValue)
      unique.push(worktree)
    }
  }
  return unique
}

// One leading slash only: `//server/share` is a network root, not a local path.
export function looksLikePosixAbsolutePath(pathValue: string): boolean {
  return pathValue.startsWith('/') && !pathValue.startsWith('//')
}

export function resolveRevParsePath(repoPath: string, value: string): string {
  if (posix.isAbsolute(value)) {
    return value
  }
  // Old git ignores `--path-format=absolute`, so resolve a relative toplevel/git-dir against the scanned repo path.
  return posix.resolve(repoPath, value)
}

/** Prefer the backlink spelling `git worktree list` keys rows by, only when it differs from --show-toplevel by case. */
export function resolveRegisteredWorktreePath(
  backlinkFile: string,
  gitDir: string,
  topLevel: string
): string {
  const backlink = backlinkFile.trimEnd().replace(/\/\.git$/, '')
  // Skip fs.realpath: it would restore the on-disk case; the case-only check below rejects any other divergence from Git.
  const candidate = posix.isAbsolute(backlink) ? backlink : posix.normalize(`${gitDir}/${backlink}`)
  return candidate.toLowerCase() === topLevel.toLowerCase() ? candidate : topLevel
}
