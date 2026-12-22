import { worktreeIdsEqual } from './worktree/id'

type TerminalOwner = { connectionId?: string | null; worktreeId?: string }

export function sameAgentStatusTerminalOwner(
  previous: TerminalOwner,
  incoming: TerminalOwner
): boolean {
  if (
    previous.worktreeId &&
    incoming.worktreeId &&
    !worktreeIdsEqual(previous.worktreeId, incoming.worktreeId)
  ) {
    return false
  }
  if (previous.connectionId === incoming.connectionId) {
    return true
  }
  return false
}
