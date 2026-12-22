/**
 * Deciding whether a worktree-removal path is somebody's home directory — and
 * whose home the caller is even allowed to ask about.
 *
 * `os.homedir()` answers for the process running Quirky. A removal routed to an
 * SSH host deletes on a different machine, with a different OS and a different
 * home, so the client answer is neither necessary nor sufficient there, and a
 * coincidental client-home prefix could refuse a legitimate remote delete
 * (#18275). Callers therefore name the machine they mean, and the ambient read
 * is reachable only through `{ kind: 'client' }`.
 */

import { homedir } from 'node:os'
import { posix } from 'node:path'

/** Whose home directory the guard may consult for a given removal. */
export type WorktreeRemovalHomeAuthority =
  /** The removal runs on this machine, so `os.homedir()` is authoritative. */
  | { kind: 'client' }
  /** The removal runs elsewhere; `homePath` is what that host reported, if anything. */
  | { kind: 'executionHost'; homePath: string | null }

export const CLIENT_REMOVAL_HOME: WorktreeRemovalHomeAuthority = { kind: 'client' }

export function executionHostRemovalHome(
  homePath: string | null | undefined
): WorktreeRemovalHomeAuthority {
  // Why `||`: an empty answer is an absent one, and `''` would otherwise read as a resolved home.
  return { kind: 'executionHost', homePath: homePath || null }
}

/**
 * Whether the host that executes the removal actually named its home directory.
 *
 * `false` is `unverifiable`, not "no home here" (docs/reference/ssh-execution-boundary.md). Every
 * gate in `worktree-removal-safety.ts` that authorises a delete requires `true`, because nothing
 * else in reach rules out a home directory:
 *
 *   - The orphan gates accept a `.git` file at the top of a directory as proof, which is also what
 *     a bare-repo dotfiles `$HOME` looks like.
 *   - The registry does not help either. `git worktree add` takes a pre-existing empty directory,
 *     and that directory can afterwards be somebody's `$HOME` — a build account's home, a
 *     container's `HOME=/workspace`. Being a linked worktree of the repo proves provenance, not
 *     that the path is not a home, and `git worktree remove --force` deletes the checkout.
 *
 * With the host's answer both are caught by containment. Without it only the path shapes remain,
 * and a home at a non-standard location has no shape to match.
 */
export function isRemovalHomeAuthorityResolved(home: WorktreeRemovalHomeAuthority): boolean {
  return home.kind === 'client' || !!home.homePath
}

export function containsPath(parentPath: string, childPath: string): boolean {
  const relativePath = posix.relative(parentPath, childPath)
  // Why: `..name` is a valid child name; only `..` and `../...` escape.
  return (
    relativePath === '' ||
    (!!relativePath &&
      relativePath !== '..' &&
      !relativePath.startsWith('../') &&
      !posix.isAbsolute(relativePath))
  )
}

/**
 * Whether removing `worktreePath` would take a home directory with it.
 *
 * True when the path is, or contains, the home of the machine that executes the
 * removal, or when its shape is a home directory. An execution host that never
 * reported a home only has the shape check — see `isRemovalHomeAuthorityResolved`
 * for who has to insist on an answer.
 */
export function isHomeDirectoryRemovalPath(
  worktreePath: string,
  home: WorktreeRemovalHomeAuthority
): boolean {
  const resolvedWorktreePath = posix.resolve(worktreePath)
  const homePath = home.kind === 'client' ? homedir() : home.homePath
  if (homePath && containsPath(resolvedWorktreePath, posix.resolve(homePath))) {
    return true
  }
  return isPosixHomeRoot(resolvedWorktreePath)
}

function isPosixHomeRoot(linuxPath: string): boolean {
  return (
    linuxPath === '/home' ||
    linuxPath === '/root' ||
    linuxPath === '/Users' ||
    /^\/home\/[^/]+$/.test(linuxPath) ||
    /^\/Users\/[^/]+$/.test(linuxPath)
  )
}
