import { FLOATING_TERMINAL_WORKTREE_ID } from '../constants'

/** The floating workspace's first group also hosts a renderer-only fixed tab. */
export function floatingOriginalGroupId(
  worktreeId: string,
  groups: readonly { id: string }[]
): string | undefined {
  return worktreeId === FLOATING_TERMINAL_WORKTREE_ID ? groups[0]?.id : undefined
}

export function isFloatingOriginalGroup(
  worktreeId: string,
  groupId: string,
  groups: readonly { id: string }[]
): boolean {
  return floatingOriginalGroupId(worktreeId, groups) === groupId
}
