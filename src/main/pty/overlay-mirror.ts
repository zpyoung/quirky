// Why: Pi (PI_CODING_AGENT_DIR) and OpenCode (OPENCODE_CONFIG_DIR) both inject
// Quirky-owned files into overlay directories that mirror a user-owned
// source dir via symlinks. The safety guarantees here -- never
// descend into a symlink during teardown, refuse to operate outside
// the overlay root, lstat-not-stat to avoid following links -- are the result
// of debugging issue #1083 (fs.rmSync following links and deleting the
// user's real Pi state). Shared in one module so a new overlay
// consumer cannot accidentally diverge from the audited cleanup behavior.

import { lstatSync, readdirSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export function mirrorEntry(sourcePath: string, targetPath: string): void {
  // Why: lstatSync (not statSync) so that if the user's source dir contains
  // its OWN symlinks (e.g. skills symlinked from ~/.agents/skills), we mirror
  // the link itself rather than resolving it.
  const sourceStats = lstatSync(sourcePath)
  const isSymlink = sourceStats.isSymbolicLink()
  const isDirectoryLike = !isSymlink && sourceStats.isDirectory()

  symlinkSync(sourcePath, targetPath, isDirectoryLike ? 'dir' : 'file')
}

export function mirrorWritableFileEntry(sourcePath: string, targetPath: string): void {
  symlinkSync(sourcePath, targetPath, 'file')
}

// Exported for tests. A "descend candidate" is an entry whose children we
// should recurse into when tearing down the overlay. Anything that is a
// symlink must NOT be a candidate
// even if it also reports isDirectory() -- following it would walk into the
// link target and delete user data, which is the bug in #1083.
export function isSafeDescendCandidate(stats: {
  isSymbolicLink(): boolean
  isDirectory(): boolean
}): boolean {
  if (stats.isSymbolicLink()) {
    return false
  }
  return stats.isDirectory()
}

// Why: the overlay tree contains symlinks that point back into the user's real
// state dir. Following one during a recursive delete destroys the *target*.
// Never descend into a symlink here: for any non-real-directory entry we unlink the link
// itself; only entries that are truly directories on disk are recursed into.
export function safeRemoveTree(path: string): void {
  let stat
  try {
    stat = lstatSync(path)
  } catch {
    return
  }

  if (!isSafeDescendCandidate(stat)) {
    try {
      unlinkSync(path)
    } catch {
      // Best-effort: a leftover link is harmless; the next spawn rebuilds the overlay.
    }
    return
  }

  let entries
  try {
    entries = readdirSync(path, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    const child = join(path, entry.name)
    if (isSafeDescendCandidate(entry)) {
      safeRemoveTree(child)
      continue
    }
    try {
      unlinkSync(child)
    } catch {
      // Best-effort, see above.
    }
  }

  try {
    rmdirSync(path)
  } catch {
    // Directory may be non-empty if an unlink above failed; harmless.
  }
}

// Why: cleanup must not traverse a symlink parent inside the owned overlay.
function hasSafeOverlayAncestors(root: string, relativeTarget: string): boolean {
  let current = root
  try {
    if (lstatSync(current).isSymbolicLink()) {
      return false
    }
  } catch (error) {
    return !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'
  }
  const segments = relativeTarget.split(sep).filter(Boolean)
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment)
    if (index === segments.length - 1) {
      break
    }
    try {
      if (lstatSync(current).isSymbolicLink()) {
        return false
      }
    } catch (error) {
      return !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'
    }
  }
  return true
}

// Why: last-line guard against an overlay-root constant ever being
// mis-resolved. Any caller that points safeRemoveTree at a path outside its
// designated overlay root is refused so a misconfiguration cannot turn into
// an `rm -rf` of arbitrary user data. Logs (rather than throws) so a buggy
// caller stays visible without crashing the PTY spawn.
export function safeRemoveOverlay(overlayDir: string, overlayRoot: string): void {
  const resolvedRoot = resolve(overlayRoot)
  const resolvedTarget = resolve(overlayDir)
  const rel = relative(resolvedRoot, resolvedTarget)
  if (
    rel === '' ||
    rel === '..' ||
    rel.startsWith(`..${sep}`) ||
    isAbsolute(rel) ||
    !hasSafeOverlayAncestors(resolvedRoot, rel)
  ) {
    console.warn(
      `[overlay-mirror] refusing to remove overlay outside root: target=${resolvedTarget} root=${resolvedRoot}`
    )
    return
  }
  safeRemoveTree(resolvedTarget)
}

export function mirrorInto(sourcePath: string, targetDir: string, name: string): void {
  // The agent may have created a same-named entry in the overlay since the last launch.
  safeRemoveOverlay(join(targetDir, name), targetDir)
  mirrorEntry(sourcePath, join(targetDir, name))
}
