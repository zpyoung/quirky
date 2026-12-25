import type { Dirent } from 'node:fs'
import { opendir } from 'node:fs/promises'
import { join, posix } from 'node:path'
import type { FileItem } from '../../shared/plugins/file-references'
import { mapWithConcurrency } from '../../shared/map-with-concurrency'
import { identityAt, isSameItem, type FileSighting } from './file-sighting'
import { listAddedGitPaths } from './source-git-objects'

/** Far more than one rename needs, and never a whole disk. */
const CANDIDATES = 2000
const CONCURRENT_CHECKS = 16
const NEVER_ENTERED = new Set(['.git', 'node_modules'])

async function entriesOf(folder: string, limit: number): Promise<Dirent[]> {
  const entries: Dirent[] = []
  const directory = await opendir(folder).catch(() => null)
  if (!directory) {
    return entries
  }
  // Leaving the loop closes the directory.
  for await (const entry of directory) {
    entries.push(entry)
    if (entries.length >= limit) {
      break
    }
  }
  return entries
}

/** Folder by folder from `start`, never through a link. */
async function pathsBelow(
  root: string,
  start: string,
  signal: AbortSignal,
  deep: boolean
): Promise<string[]> {
  const paths: string[] = []
  const folders = [start]
  for (const folder of folders) {
    if (signal.aborted || paths.length >= CANDIDATES) {
      break
    }
    for (const entry of await entriesOf(join(root, folder), CANDIDATES - paths.length)) {
      const path = posix.join(folder, entry.name)
      paths.push(path)
      if (deep && entry.isDirectory() && !NEVER_ENTERED.has(entry.name)) {
        folders.push(path)
      }
    }
  }
  return paths
}

/** Files that git has seen appear, and for a folder the ones above them. */
function withFolders(paths: string[], item: FileItem): string[] {
  if (item === 'file') {
    return paths
  }
  const folders = new Set<string>()
  for (const path of paths) {
    for (let parent = posix.dirname(path); parent !== '.'; parent = posix.dirname(parent)) {
      folders.add(parent)
    }
  }
  return [...folders]
}

/**
 * Where the item went inside its own workspace. Null when it isn't there, or when two places share
 * its identity, because then neither is certainly the one it moved to.
 */
export async function relocated(
  workspace: { root: string; kind: 'git' | 'folder' },
  previous: { path: string; item: FileItem },
  known: FileSighting,
  added: (commit: string) => Promise<string[]>,
  signal: AbortSignal
): Promise<string | null> {
  if (known.identity === null) {
    return null
  }
  const parent = posix.dirname(previous.path)
  const inGit = workspace.kind === 'git'
  const lists = await Promise.all([
    pathsBelow(workspace.root, parent, signal, !inGit),
    inGit
      ? known.checkedOut
        ? added(known.checkedOut.commit).then((paths) => withFolders(paths, previous.item))
        : []
      : pathsBelow(workspace.root, '.', signal, true)
  ])
  const candidates = [...new Set(lists.flatMap((paths) => paths.slice(0, CANDIDATES)))]
  const matches = await mapWithConcurrency(candidates, CONCURRENT_CHECKS, async (path) => {
    if (signal.aborted || path === previous.path) {
      return false
    }
    return identityAt(join(workspace.root, path)).then(
      (now) => isSameItem(known, now),
      () => false
    )
  })
  const [found, another] = candidates.filter((_path, index) => matches[index])
  return found !== undefined && another === undefined && !signal.aborted ? found : null
}

/** One listing for each commit, however many items of the checkout are missing. */
export function addedPaths(root: string, signal: AbortSignal) {
  const listed = new Map<string, Promise<string[]>>()
  return (commit: string) => {
    const paths = listed.get(commit) ?? listAddedGitPaths(root, commit, signal)
    listed.set(commit, paths)
    return paths
  }
}
