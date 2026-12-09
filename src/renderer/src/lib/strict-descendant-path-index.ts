import { normalizeRuntimePathForComparison } from '../../../shared/cross-platform-path'

export function sortWorkspaceDescendantsFirst<T extends { path: string }>(items: T[]): T[] {
  if (items.length > 1) {
    const lengths = new Map(
      items.map((item) => [item, normalizeRuntimePathForComparison(item.path).length])
    )
    items.sort((a, b) => (lengths.get(b) ?? 0) - (lengths.get(a) ?? 0))
  }
  return items
}

export function* strictAncestorPaths(path: string): IterableIterator<string> {
  for (let slash = path.lastIndexOf('/'); slash > 0; slash = path.lastIndexOf('/', slash - 1)) {
    const prefix = path.slice(0, slash)
    if (prefix !== '/') {
      yield prefix
    }
    if (slash === 2 && /^[a-z]:$/.test(prefix)) {
      yield path.slice(0, 3)
    }
  }
  if (path.length > 1 && path.startsWith('/')) {
    yield '/'
  }
}

export class StrictDescendantPathIndex<T extends { path: string }> {
  private readonly keysByItem = new Map<T, string[]>()
  private readonly descendantsByAncestor = new Map<string, Set<T>>()

  constructor(
    private readonly qualify: (scope: string, path: string) => string = (_, path) => path
  ) {}

  add(item: T, scope = ''): boolean {
    if (this.keysByItem.has(item)) {
      return false
    }
    const keys: string[] = []
    for (const ancestor of strictAncestorPaths(normalizeRuntimePathForComparison(item.path))) {
      const key = this.qualify(scope, ancestor)
      keys.push(key)
      let bucket = this.descendantsByAncestor.get(key)
      if (!bucket) {
        bucket = new Set()
        this.descendantsByAncestor.set(key, bucket)
      }
      bucket.add(item)
    }
    this.keysByItem.set(item, keys)
    return true
  }

  remove(item: T): boolean {
    const keys = this.keysByItem.get(item)
    if (!keys) {
      return false
    }
    this.keysByItem.delete(item)
    for (const key of keys) {
      const bucket = this.descendantsByAncestor.get(key)
      if (bucket?.delete(item) && bucket.size === 0) {
        this.descendantsByAncestor.delete(key)
      }
    }
    return true
  }

  find(path: string, scope = ''): ReadonlySet<T> | undefined {
    return this.descendantsByAncestor.size > 0
      ? this.descendantsByAncestor.get(this.qualify(scope, normalizeRuntimePathForComparison(path)))
      : undefined
  }

  clear(): void {
    this.keysByItem.clear()
    this.descendantsByAncestor.clear()
  }
}
