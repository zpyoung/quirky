import { statSync } from 'node:fs'
import { readdir } from 'node:fs/promises'

const FOLDER_NAME_SEPARATOR = /:/g
const PROJECT_KEY_PREFIXES = ['project', 'folder'] as const

export function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** Identifies a directory by device and inode, so a deleted and recreated one reads as different. */
export function directoryIdOf(path: string): string | null {
  try {
    const { dev, ino } = statSync(path)
    return `${dev}:${ino}`
  } catch {
    return null
  }
}

/** The directory name a project's workflow files live under. */
export function projectDirectoryName(projectKey: string): string {
  return projectKey.replace(FOLDER_NAME_SEPARATOR, '-')
}

/**
 * The project key a workflow directory belongs to, or null when no project key maps to that name.
 * The separator turns every colon into a dash, so only keys with a known prefix can be recovered.
 */
export function projectKeyOfDirectory(name: string): string | null {
  for (const prefix of PROJECT_KEY_PREFIXES) {
    const rest = name.slice(prefix.length + 1)
    if (rest !== '' && name.startsWith(`${prefix}-`)) {
      const key = `${prefix}:${rest}`
      return projectDirectoryName(key) === name ? key : null
    }
  }
  return null
}

/**
 * The project keys of the workflow directories under `root`, whether or not they hold workflow
 * rows yet. A root that cannot be listed gives none and is logged; it never rejects.
 */
export async function projectKeysOnDisk(
  root: string,
  log: (message: string, error?: unknown) => void
): Promise<string[]> {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (!isMissingFile(error)) {
      log(`workflow directories could not be listed: ${String(error)}`, error)
    }
    return []
  }
  return entries.flatMap((entry) => {
    const key = entry.isDirectory() ? projectKeyOfDirectory(entry.name) : null
    return key === null ? [] : [key]
  })
}
