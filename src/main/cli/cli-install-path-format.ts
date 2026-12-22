import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'

export function splitPathEntries(value: string | null): string[] {
  if (!value) {
    return []
  }
  return value
    .split(':')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

export function uniquePathEntries(entries: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const entry of entries) {
    if (seen.has(entry)) {
      continue
    }
    seen.add(entry)
    result.push(entry)
  }
  return result
}

export function samePathEntry(left: string, right: string): boolean {
  return left === right
}

export function isPathInsideOrEqual(parentPath: string, childPath: string): boolean {
  const childRelative = relative(parentPath, childPath)
  return childRelative === '' || (!childRelative.startsWith('..') && !isAbsolute(childRelative))
}

export async function isExecutableFile(commandPath: string): Promise<boolean> {
  try {
    const stats = await stat(commandPath)
    if (!stats.isFile()) {
      return false
    }
    await access(commandPath, constants.X_OK)
    return true
  } catch {
    return false
  }
}
