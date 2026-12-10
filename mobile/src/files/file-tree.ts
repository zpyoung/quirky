import { MEDIA_FILE_MIME_TYPES } from '../../../src/shared/media-file-extensions'
// Pure tree projection for the mobile file explorer. Mobile mirrors desktop
// browse semantics by flattening cached files.readDir results as folders open.
import { compareDirEntries } from '../../../src/shared/file-name-sort'

export type MobileDirEntry = {
  name: string
  isDirectory: boolean
  isSymlink?: boolean
}

export type MobileFileKind = 'text' | 'binary'

export type TreeNode = {
  id: string
  name: string
  relativePath: string
  depth: number
  kind: 'directory' | MobileFileKind
  isSymlink?: boolean
  entryCount?: number
  searchResult?: true
}

export type DirectoryState = {
  entries: MobileDirEntry[]
  loading?: boolean
  error?: string
  total?: number
  hasMore?: boolean
}

export type DirectoryCache = Record<string, DirectoryState | undefined>

export type InlineStatusNode = {
  id: string
  relativePath: string
  depth: number
  kind: 'loading' | 'error'
  message?: string
}

export type FileExplorerRow =
  | TreeNode
  | InlineStatusNode
  | { kind: 'search-status'; id: string; label: string; loading?: boolean }
  | {
      kind: 'content-match'
      id: string
      relativePath: string
      line: number
      column: number
      lineContent: string
    }
  | {
      id: string
      relativePath: string
      depth: number
      kind: 'more'
      loaded: number
      total: number
      loading?: boolean
      error?: string
    }

export const DIRECTORY_PAGE_SIZE = 500

const DESKTOP_EXCLUDED_NAMES = new Set(['.git', 'node_modules'])
const BINARY_EXTENSIONS = new Set([
  ...Object.keys(MEDIA_FILE_MIME_TYPES),
  '.avif',
  '.bmp',
  '.gif',
  '.heic',
  '.ico',
  '.jpeg',
  '.jpg',
  '.mov',
  '.mp3',
  '.mp4',
  '.pdf',
  '.png',
  '.webp',
  '.zip'
])

export function flattenDirectoryCache(
  cache: DirectoryCache,
  expanded: ReadonlySet<string>
): FileExplorerRow[] {
  const rows: FileExplorerRow[] = []
  visitDirectory('', 0, cache, expanded, rows)
  return rows
}

function visitDirectory(
  relativePath: string,
  depth: number,
  cache: DirectoryCache,
  expanded: ReadonlySet<string>,
  rows: FileExplorerRow[]
): void {
  const state = getDirectoryCacheState(cache, relativePath)
  const entries = state?.entries ?? []
  const visibleEntries = entries
    .filter(shouldIncludeMobileFileExplorerEntry)
    .sort(compareDirEntries)

  for (const entry of visibleEntries) {
    const childPath = joinRelativePath(relativePath, entry.name)
    const node = toTreeNode(entry, childPath, depth)
    const total = entry.isDirectory ? getDirectoryCacheState(cache, childPath)?.total : undefined
    if (total !== undefined && total > DIRECTORY_PAGE_SIZE) {
      node.entryCount = total
    }
    rows.push(node)
    if (entry.isDirectory && expanded.has(childPath)) {
      const childState = getDirectoryCacheState(cache, childPath)
      if (childState?.loading && !childState.hasMore) {
        rows.push({
          id: `loading:${childPath}`,
          relativePath: childPath,
          depth: depth + 1,
          kind: 'loading'
        })
      } else if (childState?.error && !childState.hasMore) {
        rows.push({
          id: `error:${childPath}`,
          relativePath: childPath,
          depth: depth + 1,
          kind: 'error',
          message: childState.error
        })
      } else {
        visitDirectory(childPath, depth + 1, cache, expanded, rows)
      }
    }
  }
  if (state?.hasMore) {
    rows.push({
      id: `more:${relativePath}`,
      relativePath,
      depth,
      kind: 'more',
      loaded: entries.length,
      total: state.total ?? entries.length,
      loading: state.loading,
      error: state.error
    })
  }
}

function toTreeNode(entry: MobileDirEntry, relativePath: string, depth: number): TreeNode {
  return {
    id: `${entry.isDirectory ? 'dir' : 'file'}:${relativePath}`,
    name: entry.name,
    relativePath,
    depth,
    kind: entry.isDirectory ? 'directory' : getMobileFileKind(relativePath),
    isSymlink: entry.isSymlink
  }
}

export function searchLoadedFiles(cache: DirectoryCache, needle: string): TreeNode[] {
  return Object.entries(cache).flatMap(([directory, state]) =>
    (state?.entries ?? []).flatMap((entry) =>
      !entry.isDirectory && entry.name.toLowerCase().includes(needle)
        ? [toTreeNode(entry, joinRelativePath(directory, entry.name), 0)]
        : []
    )
  )
}

export function shouldIncludeMobileFileExplorerEntry(entry: MobileDirEntry): boolean {
  return !DESKTOP_EXCLUDED_NAMES.has(entry.name)
}

export function getDirectoryCacheState(
  cache: DirectoryCache,
  relativePath: string
): DirectoryState | undefined {
  // Why: repository paths are arbitrary object keys; inherited keys like
  // "constructor" must not masquerade as loaded directory state.
  return Object.hasOwn(cache, relativePath) ? cache[relativePath] : undefined
}

export function joinRelativePath(parentPath: string, name: string): string {
  return parentPath ? `${parentPath}/${name}` : name
}

export function getMobileFileKind(relativePath: string): MobileFileKind {
  const basename = relativePath.split('/').pop() ?? relativePath
  const dotIndex = basename.lastIndexOf('.')
  if (dotIndex <= 0) {
    return 'text'
  }
  return BINARY_EXTENSIONS.has(basename.slice(dotIndex).toLowerCase()) ? 'binary' : 'text'
}

export function isMarkdownPath(relativePath: string): boolean {
  return /\.(md|mdx|markdown)$/i.test(relativePath)
}
