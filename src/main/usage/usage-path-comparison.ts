import { posix } from 'node:path'

/** Key for grouping by location: slash/case differences must not fragment one folder into many. */
export function normalizeComparablePath(pathValue: string): string {
  const normalized = pathValue.replace(/\\/g, '/')
  return normalized
}

export function normalizeFsPath(pathValue: string): string {
  return posix.normalize(posix.resolve(pathValue))
}
