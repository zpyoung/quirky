import { posix } from 'node:path'

export function normalizeRelativePath(path: string): string {
  return path.replace(/\/+/g, '/').replace(/^\/+/, '')
}

export function relativeToSearchRoot(rootPath: string, absolutePath: string): string {
  return posix.relative(rootPath, absolutePath)
}

export function resolveSearchResultPath(rootPath: string, reportedPath: string): string {
  return posix.isAbsolute(reportedPath) ? reportedPath : posix.resolve(rootPath, reportedPath)
}

export function joinSearchRoot(rootPath: string, relativePath: string): string {
  return posix.join(rootPath, relativePath)
}
