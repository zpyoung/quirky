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
export function readWorkspaceCleanupHold(
  worktreeId: string,
  ignoreFinishedReports = false
): WorkspaceCleanupHold | null {
  if (isWorkstreamMember?.(worktreeId)) {
    return 'workstream-member'
  }
  return getAvatarHold()?.holdsWorktree(worktreeId, ignoreFinishedReports) ? 'avatar-held' : null
}
