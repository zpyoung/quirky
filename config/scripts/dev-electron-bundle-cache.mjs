import { execFileSync } from 'node:child_process'
import { readdirSync, statSync, utimesSync } from 'node:fs'
import path from 'node:path'

/** Written once a bundle is fully built and signed; the launcher only reuses bundles that have it. */
export const DEV_BUNDLE_MARKER_FILENAME = 'quirky-dev-electron-app.json'

export function getDevBundleProcessTable(execFile = execFileSync) {
  // Not pgrep: macOS pgrep has no -a (a Linux procps extension) and silently prints bare PIDs,
  // which reads as "nothing is running" and deletes a live bundle. -ww keeps the command column
  // from being truncated. The raw text is searched directly; see isDevBundleInUse for why it is
  // deliberately not parsed into paths.
  try {
    return execFile('/bin/ps', ['-Awwo', 'command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000
    })
  } catch {
    // Treating a failure as "nothing live" would risk deleting a running bundle, so skip pruning.
    return null
  }
}

// Why this module exists: `out/electron-dev` accumulates one ~270MB copy of Electron.app per
// (branch title x Electron version x bundle layout). The runner only ever clears the directory it is
// about to rebuild, so siblings from renamed branches and past upgrades are never reclaimed --
// measured at 143 directories / 38GB across one developer's worktrees.

// Age restarts whenever the launcher checks, reuses or finishes building a bundle (touchDevBundle),
// which covers the build-to-spawn gap where no process reveals the bundle yet. Full builds measured
// at 130-200s, so the margin is 5-10x.
export const RECENT_DEV_BUNDLE_WINDOW_MS = 15 * 60 * 1000

/**
 * Which cached bundle directories are safe to reclaim.
 *
 * Three things are protected, and every one of them is a directory some other process still needs:
 *
 * - the bundle this run is about to use;
 * - a bundle a live dev instance is running from. Deleting it can crash that instance mid-session,
 *   and developers routinely run several at once;
 * - a bundle built, reused or touched within RECENT_DEV_BUNDLE_WINDOW_MS. It may be mid-copy or
 *   finished but not yet spawned; either way it cannot appear in the process table, so a sibling
 *   worktree's sweep would otherwise delete it before its launcher starts Electron.
 *
 * `processTable` is raw `ps` output, searched for each candidate rather than parsed into paths.
 * Parsing was tried twice and failed twice in the same dangerous direction -- a regex that missed a
 * live process yielded "nothing is running" and deleted its bundle. Searching for a known absolute
 * directory is immune to spaces and shell-significant characters in the path, and the trailing
 * slash keeps `<dir>2` from being mistaken for `<dir>`.
 */
export function isDevBundleInUse(dir, processTable) {
  // Both spellings: macOS realpaths /tmp to /private/tmp, and `ps` preserves whatever spelling the
  // process was launched with. A mismatch would read as "not running" and delete a live bundle.
  // Checking both can only ever protect more, which is the safe direction.
  const alternate = dir.startsWith('/private/') ? dir.slice('/private'.length) : `/private${dir}`
  return processTable.includes(`${dir}/`) || processTable.includes(`${alternate}/`)
}

export function selectStaleDevBundleDirs({
  bundles,
  currentDir,
  processTable,
  nowMs,
  minAgeMs = 0
}) {
  const protectedAgeMs = Math.max(minAgeMs, RECENT_DEV_BUNDLE_WINDOW_MS)
  return bundles
    .filter(
      ({ dir, mtimeMs }) =>
        dir !== currentDir &&
        !isDevBundleInUse(dir, processTable) &&
        nowMs - mtimeMs >= protectedAgeMs
    )
    .map(({ dir }) => dir)
}

export function collectDevBundles(worktree) {
  const root = path.join(worktree, 'out', 'electron-dev')
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => {
        const dir = path.join(root, entry.name)
        return { dir, mtimeMs: statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? 0 }
      })
  } catch {
    return []
  }
}

export function touchDevBundle(dir) {
  const now = new Date()
  try {
    utimesSync(dir, now, now)
  } catch {}
}
