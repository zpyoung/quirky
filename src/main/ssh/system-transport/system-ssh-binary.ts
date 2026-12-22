import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { posix } from 'node:path'

function systemSshPaths(): string[] {
  return ['/usr/bin/ssh', '/usr/local/bin/ssh', '/opt/homebrew/bin/ssh']
}

function findSshOnPath(): string | null {
  const pathValue = process.env.PATH
  if (!pathValue) {
    return null
  }
  const pathApi = posix
  const executable = 'ssh'
  for (const entry of pathValue.split(pathApi.delimiter)) {
    const directory = entry.trim().replace(/^"|"$/g, '')
    if (!directory) {
      continue
    }
    const candidate = pathApi.join(directory, executable)
    try {
      if (!statSync(candidate).isFile()) {
        continue
      }
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {
      continue
    }
  }
  return null
}

/**
 * Find the system ssh binary path. Returns null if not found.
 */
export function findSystemSsh(): string | null {
  if (process.env.QUIRKY_SYSTEM_SSH_PATH) {
    return process.env.QUIRKY_SYSTEM_SSH_PATH
  }
  for (const candidate of systemSshPaths()) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return findSshOnPath()
}
