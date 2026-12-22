export type IndexedPath = {
  absolutePath: string
  normalizedPath: string
}

export class IndexedPathLookup<T> {
  private readonly values = new Map<string, T>()
  // Why: bounds an ancestor walk to folder depths a key can match.
  private shortestKey = Infinity
  private longestKey = -1

  add(path: IndexedPath, value: T): void {
    const key = path.normalizedPath
    this.shortestKey = Math.min(this.shortestKey, key.length)
    this.longestKey = Math.max(this.longestKey, key.length)
    this.values.set(key, value)
  }

  get minKeyLength(): number {
    return this.shortestKey
  }

  get maxKeyLength(): number {
    return this.longestKey
  }

  get(normalizedPath: string): T | undefined {
    return this.values.get(normalizedPath)
  }
}

/** The file's path below the nearest folder in the lookup, in the watcher's spelling; a moved folder reports only itself. */
export function pathBelowFolderIn(
  folderLookup: IndexedPathLookup<IndexedPath>,
  normalizedFilePath: string,
  /** The watched root's normalized path with a trailing `/`. */
  rootPrefix: string
): string | undefined {
  const path = normalizedFilePath
  // The watcher reports nothing above its root, so the walk stops there.
  const rootEnd = path.startsWith(rootPrefix) ? rootPrefix.length - 1 : 0
  const lowestEnd = Math.max(1, rootEnd, folderLookup.minKeyLength)
  const firstEnd = path.lastIndexOf('/', folderLookup.maxKeyLength)
  for (let end = firstEnd; end >= lowestEnd; end = path.lastIndexOf('/', end - 1)) {
    const folder = folderLookup.get(path.slice(0, end))
    if (folder) {
      // Key the tab in the watcher's spelling so a later create of the file itself cancels the mark.
      return folder.normalizedPath + path.slice(end)
    }
  }
  return undefined
}
