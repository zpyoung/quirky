import { relativePathInsideRoot } from '../../../shared/cross-platform-path'
import { WATCHER_IGNORE_DIRS } from '../../../shared/watcher-ignore-dirs'

// Why the Library names: a macOS watch rooted above ~/Library skips it and its app containers (macos-protected-watch-exclusions).
const IGNORED_WATCH_DIRS = new Set([
  ...WATCHER_IGNORE_DIRS,
  'Library',
  'Containers',
  'Group Containers'
])

/**
 * Folders from `from` down to `path`, outermost first and in `path`'s own spelling, whose recursive watch reports
 * changes in `path`. Null when only a watch on `path` itself can, e.g. outside `from`.
 * `from` must have no symlink between it and `path` (the deepest link, or a folder at or below it).
 */
export function coveringAncestors(path: string, from: string): string[] | null {
  const trimmed = path.replace(/\/+$/, '') || '/'
  const relative = relativePathInsideRoot(from, trimmed)
  if (relative === null || !trimmed.endsWith(relative)) {
    return null
  }
  // Why the folder's own spelling: ancestors are looked up as open tab folder keys, which use it.
  const fromEnd = trimmed.length - relative.length
  const ancestors = [relative === '' ? trimmed : trimmed.slice(0, fromEnd - 1) || '/']
  let lastIgnored = -1
  let start = fromEnd
  for (let index = fromEnd; relative !== '' && index <= trimmed.length; index += 1) {
    if (index === trimmed.length || trimmed[index] === '/') {
      if (IGNORED_WATCH_DIRS.has(trimmed.slice(start, index))) {
        lastIgnored = ancestors.length - 1
      }
      ancestors.push(trimmed.slice(0, index))
      start = index + 1
    }
  }
  // Why past the last ignored folder: the watcher skips it, so a watch above it doesn't see this folder.
  return lastIgnored === -1 ? ancestors : ancestors.slice(lastIgnored + 1)
}
