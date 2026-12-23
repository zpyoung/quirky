import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/definitive-filesystem-absence'

export type RevertLocation = {
  /** The turn's folder with its own links followed. */
  folder: string
  /** Relative to the folder, as the turn's file list names it. */
  path: string
  absolute: string
}

/** Whether the location's path still leads into its folder and, for a file that was opened from
 *  it, still names that very file. */
export async function isStillAtRevertLocation(
  { folder, path, absolute }: RevertLocation,
  opened?: { dev: bigint; ino: bigint }
): Promise<boolean> {
  // a folder since replaced by a link resolves somewhere else
  if ((await locateRevertFile(folder, path))?.absolute !== absolute) {
    return false
  }
  if (!opened) {
    return true
  }
  const named = await lstat(absolute, { bigint: true }).catch(() => null)
  return named?.dev === opened.dev && named.ino === opened.ino
}

/** Where `path` is inside `folder`, or null when it climbs out or passes through any link. A file
 *  that is not there yet still has a location. */
export async function locateRevertFile(
  folder: string,
  path: string
): Promise<RevertLocation | null> {
  const parts = path.split('/')
  if (parts.some((part) => ['', '.', '..', '.git'].includes(part.toLowerCase()))) {
    return null
  }
  let root: string
  try {
    root = await realpath(folder)
  } catch {
    return null
  }
  let reached = root
  for (const part of parts) {
    reached = join(reached, part)
    try {
      if ((await lstat(reached)).isSymbolicLink()) {
        return null
      }
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        break
      }
      return null
    }
  }
  return { folder: root, path, absolute: join(root, ...parts) }
}
