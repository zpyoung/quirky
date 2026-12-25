import { lstat, readdir } from 'node:fs/promises'
import { posix } from 'node:path'
import {
  SOURCE_SNAPSHOT_LIMITS,
  sourceRelativePath,
  type SourceOmission
} from '../../shared/plugins/source-snapshots'
import { plainFolderExclusion, sourcePathExclusion } from './source-path-exclusion'
import { listGitTree, listGitWorkingPaths, type GitTreeEntry } from './source-git-objects'

const MAX_WALKED = SOURCE_SNAPSHOT_LIMITS.files * 5

/** One candidate; `omitted` says why it stays out. Paths here never leave the host unless captured. */
export type ListedSource = {
  relativePath: string
  omitted?: SourceOmission
  blob?: { oid: string; bytes: number }
}

function byPath(left: ListedSource, right: ListedSource): number {
  return left.relativePath < right.relativePath ? -1 : 1
}

function listedFile(relativePath: string, omitted: SourceOmission | null): ListedSource {
  // A name Git could not decode comes back with U+FFFD and would point at some other file.
  if (!sourceRelativePath.safeParse(relativePath).success || relativePath.includes('\uFFFD')) {
    return { relativePath, omitted: 'unsupported' }
  }
  return omitted ? { relativePath, omitted } : { relativePath }
}

async function gitWorkingSources(
  root: string,
  folder: string,
  signal: AbortSignal
): Promise<ListedSource[]> {
  const paths = await listGitWorkingPaths(posix.join(root, folder), signal)
  return paths.map((path) => {
    const relativePath = posix.join(folder, path)
    return listedFile(relativePath, sourcePathExclusion(relativePath))
  })
}

async function folderSources(root: string, signal: AbortSignal): Promise<ListedSource[]> {
  const listed: ListedSource[] = []
  const folders = ['']
  while (folders.length > 0) {
    signal.throwIfAborted()
    const folder = folders.pop()!
    if (listed.length >= MAX_WALKED) {
      listed.push({ relativePath: '', omitted: 'limit' })
      break
    }
    try {
      const entries = await readdir(posix.join(root, folder), { withFileTypes: true })
      // A folder workspace often holds several repositories, each with its own ignore rules.
      if (entries.some((entry) => entry.name === '.git')) {
        for (const source of await gitWorkingSources(root, folder, signal)) {
          listed.push(source)
        }
        continue
      }
      for (const entry of entries) {
        const relativePath = posix.join(folder, entry.name)
        if (entry.isSymbolicLink()) {
          listed.push({ relativePath, omitted: 'link' })
        } else if (entry.isDirectory()) {
          const omitted = plainFolderExclusion(relativePath, true)
          if (omitted) {
            listed.push({ relativePath, omitted })
          } else {
            folders.push(relativePath)
          }
        } else if (entry.isFile()) {
          listed.push(listedFile(relativePath, plainFolderExclusion(relativePath, false)))
        } else {
          listed.push({ relativePath, omitted: 'unsupported' })
        }
      }
    } catch {
      signal.throwIfAborted()
      listed.push({ relativePath: folder, omitted: 'unreadable' })
    }
  }
  return listed
}

function isRepository(root: string, folder: string): Promise<boolean> {
  return lstat(posix.join(root, folder, '.git')).then(
    () => true,
    () => false
  )
}

/** The closest repository that holds a folder and lies inside the workspace, not at its root. */
export async function nestedRepository(root: string, folder: string): Promise<string | undefined> {
  for (let inside = folder; inside !== '' && inside !== '.'; inside = posix.dirname(inside)) {
    if (await isRepository(root, inside)) {
      return inside
    }
  }
  return undefined
}

/** Why the listing leaves out one file by its name, without listing the workspace. */
export async function workingSourceExclusion(
  kind: 'git' | 'folder',
  root: string,
  relativePath: string
): Promise<SourceOmission | null> {
  if (kind === 'git') {
    return sourcePathExclusion(relativePath)
  }
  const parents = relativePath.split('/').slice(0, -1)
  for (let depth = 0; depth <= parents.length; depth += 1) {
    const folder = parents.slice(0, depth).join('/')
    const omitted = folder ? plainFolderExclusion(folder, true) : null
    if (omitted) {
      return omitted
    }
    if (await isRepository(root, folder)) {
      return sourcePathExclusion(relativePath)
    }
  }
  return plainFolderExclusion(relativePath, false)
}

export async function listWorkingSources(
  kind: 'git' | 'folder',
  root: string,
  signal: AbortSignal
): Promise<ListedSource[]> {
  const listed = await (kind === 'git'
    ? gitWorkingSources(root, '', signal)
    : folderSources(root, signal))
  return listed.sort(byPath)
}

function treeEntryOmission({ mode, type, bytes, path }: GitTreeEntry): SourceOmission | null {
  if (mode === '120000') {
    return 'link'
  }
  if (type !== 'blob') {
    return 'unsupported'
  }
  return (
    sourcePathExclusion(path) ?? (bytes > SOURCE_SNAPSHOT_LIMITS.fileBytes ? 'oversized' : null)
  )
}

export async function listCommittedSources(
  root: string,
  commit: string,
  signal: AbortSignal,
  /** The nested repository that holds the commit. */
  repository = ''
): Promise<ListedSource[]> {
  const entries = await listGitTree(posix.join(root, repository), commit, signal)
  return entries
    .map((entry) => (repository ? { ...entry, path: `${repository}/${entry.path}` } : entry))
    .map((entry) => ({
      ...listedFile(entry.path, treeEntryOmission(entry)),
      blob: { oid: entry.oid, bytes: entry.bytes }
    }))
    .sort(byPath)
}
