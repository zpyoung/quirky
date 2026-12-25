import type { DetectedWorktreeListResult } from './types'

/** Every worktree a listing found registered, including those it hides because their volume may be unmounted. */
export function registeredWorktreeIds(
  listing: Pick<DetectedWorktreeListResult, 'worktrees' | 'unmountedWorktreeIds'>
): Set<string> {
  return new Set([
    ...listing.worktrees.map((worktree) => worktree.id),
    ...(listing.unmountedWorktreeIds ?? [])
  ])
}
