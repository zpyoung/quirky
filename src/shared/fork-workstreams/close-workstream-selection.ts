import type { ClosePreviewMember } from './workstream-types'
import type { WorkspaceKey } from '../folder-workspace-types'
import { worktreeRemovalReplyTimeoutMs } from '../worktree/archive-hook-removal-gate'

export function isRemovableCloseMember(entry: ClosePreviewMember): boolean {
  return entry.member.ownership === 'owned'
}

export function isUnsafeCloseMember(entry: ClosePreviewMember): boolean {
  return (
    isRemovableCloseMember(entry) && (entry.dirtyFileCount !== 0 || entry.unpushedCommitCount !== 0)
  )
}

export function initialCloseRemoval(members: readonly ClosePreviewMember[]): Set<WorkspaceKey> {
  return new Set(
    members
      .filter((entry) => isRemovableCloseMember(entry) && entry.preselectRemove)
      .map((entry) => entry.member.workspaceKey)
  )
}

export function closeRemovalKeys(
  members: readonly ClosePreviewMember[],
  checked: ReadonlySet<string>
): WorkspaceKey[] {
  return members
    .filter((entry) => isRemovableCloseMember(entry) && checked.has(entry.member.workspaceKey))
    .map((entry) => entry.member.workspaceKey)
}

export function closePreviewMemberLabel(entry: ClosePreviewMember): string {
  const { branch, workspaceKey } = entry.member
  return (branch ? branch.replace(/^refs\/heads\//, '') : entry.displayName) ?? workspaceKey
}

export const WORKSTREAM_CLOSE_PREVIEW_TIMEOUT_MS = 60_000

export function workstreamCloseTimeoutMs(removeCount: number): number {
  return worktreeRemovalReplyTimeoutMs(true) * Math.max(1, removeCount)
}
