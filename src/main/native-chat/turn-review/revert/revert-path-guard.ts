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
