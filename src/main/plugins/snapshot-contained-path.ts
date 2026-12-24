import { realpath } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'

export async function ensureContainedPath(rootDir: string, relativePath: string): Promise<string> {
  const realRoot = await realpath(rootDir)
  const candidate = resolve(realRoot, relativePath)
  const rel = relative(realRoot, candidate)
  if (!rel || rel.startsWith('..') || rel.includes(`${sep}.git${sep}`) || rel === '.git') {
    throw new Error('path_escape')
  }
  // Verify existing ancestor symlinks do not escape realRoot.
  let parent = dirname(candidate)
  while (parent !== realRoot && parent.startsWith(realRoot + sep)) {
    try {
      const realParent = await realpath(parent)
      if (realParent !== realRoot && !realParent.startsWith(realRoot + sep)) {
        throw new Error('path_escape')
      }
      break
    } catch (error) {
      if (error instanceof Error && error.message === 'path_escape') {
        throw error
      }
      parent = dirname(parent)
    }
  }
  return candidate
}

/** The folder itself may be a link, which would run the command wherever it points. */
export async function resolveSnapshotCwd(
  snapshotPath: string,
  relativePath?: string
): Promise<string> {
  if (!relativePath) {
    return snapshotPath
  }
  const realRoot = await realpath(snapshotPath)
  const cwd = await realpath(await ensureContainedPath(snapshotPath, relativePath))
  if (cwd !== realRoot && !cwd.startsWith(realRoot + sep)) {
    throw new Error('path_escape')
  }
  return cwd
}
