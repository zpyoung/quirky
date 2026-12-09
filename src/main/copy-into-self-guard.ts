import type { BigIntStats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { dirname, parse, resolve, sep } from 'node:path'

/** fs.cp's isSrcSubdir plus checkParentPaths: also catches a destination reached through a link. */
export async function assertNotCopyIntoSelf(
  source: string,
  sourceStat: BigIntStats,
  destination: string
): Promise<void> {
  const intoSelf = (): Error =>
    Object.assign(
      new Error(`ERR_FS_CP_EINVAL: cannot copy ${source} to a subdirectory of self ${destination}`),
      { code: 'ERR_FS_CP_EINVAL', path: destination, syscall: 'cp' }
    )
  const sourceParts = resolve(source).split(sep).filter(Boolean)
  const destinationParts = resolve(destination).split(sep).filter(Boolean)
  if (sourceParts.every((part, index) => destinationParts[index] === part)) {
    throw intoSelf()
  }
  const sourceParent = resolve(dirname(source))
  for (
    let parent = resolve(dirname(destination));
    parent !== sourceParent && parent !== parse(parent).root;
    parent = dirname(parent)
  ) {
    // A missing folder is not the source, but a higher one reached through a link may be.
    const parentStat = await stat(parent, { bigint: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          return null
        }
        throw error
      }
    )
    if (parentStat && isSameFile(sourceStat, parentStat)) {
      throw intoSelf()
    }
  }
}

function isSameFile(left: BigIntStats, right: BigIntStats): boolean {
  return Boolean(right.ino && right.dev && right.ino === left.ino && right.dev === left.dev)
}
