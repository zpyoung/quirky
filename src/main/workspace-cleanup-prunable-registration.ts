import { lstat } from 'node:fs/promises'
import type { GitWorktreeInfo } from '../shared/worktree/types'
import { getExternalVolumeRoot } from './ipc/external-volume-mounts'
import { isWorktreePathMissing } from './worktree-removal-safety'

/** A missing checkout is not proof when its whole volume is unavailable. */
export async function getCleanupPrunableRegistrationHead(
  worktree: Pick<GitWorktreeInfo, 'path' | 'head' | 'locked' | 'prunable' | 'isMainWorktree'>
): Promise<string | undefined> {
  if (worktree.isMainWorktree || worktree.locked || !worktree.prunable || !worktree.head) {
    return undefined
  }
  const volume = getExternalVolumeRoot(worktree.path)
  if (volume) {
    const mounted = await Promise.all([lstat(volume), lstat('/Volumes')]).then(
      ([entry, parent]) => entry.isDirectory() && entry.dev !== parent.dev,
      () => false
    )
    if (!mounted) {
      return undefined
    }
  }
  return (await isWorktreePathMissing(worktree.path)) ? worktree.head : undefined
}
