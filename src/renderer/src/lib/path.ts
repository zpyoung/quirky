import { getRuntimePathBasename, relativePathInsideRoot } from '../../../shared/cross-platform-path'

function stripLeadingSeparators(path: string): string {
  return path.replace(/^[\\/]+/, '')
}

export function normalizeRelativePath(path: string, rootPath?: string | null): string {
  if (rootPath) {
    return path.replace(/^\/+/, '').replace(/\/+/g, '/')
  }
  return stripLeadingSeparators(path).replace(/[\\/]+/g, '/')
}

export function getRelativePathInsideRoot(
  filePath: string,
  rootPath: string | null
): string | null {
  if (!rootPath) {
    return null
  }
  // Why: delegate so renderer containment folds Unicode the same way the rest of
  // the app does — a local copy silently missed NFD-vs-NFC matches (#10832).
  return relativePathInsideRoot(rootPath, filePath)
}

export function basename(path: string): string {
  return getRuntimePathBasename(path)
}

export function dirname(path: string): string {
  const normalizedPath = path.replace(/\/+$/, '')

  if (!normalizedPath) {
    return '/'
  }

  const lastSeparatorIndex = normalizedPath.lastIndexOf('/')

  if (lastSeparatorIndex === -1) {
    return '.'
  }

  if (lastSeparatorIndex === 0) {
    return '/'
  }

  return normalizedPath.slice(0, lastSeparatorIndex)
}

export function joinPath(basePath: string, relativePath: string): string {
  if (!basePath) {
    return relativePath
  }

  if (!relativePath) {
    return basePath
  }
  const separator = '/'
  const normalizedBasePath = basePath.replace(/\/+$/, '')
  const normalizedRelativePath = relativePath.replace(/^\/+/, '').replace(/\/+/g, '/')

  return `${normalizedBasePath}${separator}${normalizedRelativePath}`
}
