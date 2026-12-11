import { getAvatarHold } from './avatar/avatar-hold'

type WorkspaceCleanupHold = 'workstream-member' | 'avatar-held'

let isWorkstreamMember: ((worktreeId: string) => boolean) | null = null

/** Registered by the workstream supervisor, which owns the member index. */
export function setWorkspaceCleanupWorkstreamMembership(
  predicate: ((worktreeId: string) => boolean) | null
): void {
  isWorkstreamMember = predicate
}

/** Why cleanup must leave this workspace alone: an open workstream still uses it, or the avatar holds an item about it. */
export function readWorkspaceCleanupHold(worktreeId: string): WorkspaceCleanupHold | null {
  if (isWorkstreamMember?.(worktreeId)) {
    return 'workstream-member'
  }
  return getAvatarHold()?.holdsWorktree(worktreeId) ? 'avatar-held' : null
}

export function assertWorkspaceNotHeldForRemoval(worktreeId: string): void {
  switch (readWorkspaceCleanupHold(worktreeId)) {
    case 'workstream-member':
      throw new Error(
        'An open workstream still uses this workspace. Remove it from the workstream before deleting it.'
      )
    case 'avatar-held':
      throw new Error(
        'The avatar is holding an item for this workspace. Resolve the item before deleting it.'
      )
    case null:
      break
  }
}
