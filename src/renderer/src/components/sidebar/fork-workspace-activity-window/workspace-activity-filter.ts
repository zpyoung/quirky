import type { Repo } from '../../../../../shared/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../shared/execution-host'
import {
  workspaceActivityCutoff,
  workspaceActivityTime
} from '../../../../../shared/fork-workspace-activity-window/workspace-activity-recency'
import type { WorkspaceActivityWindow } from '../../../../../shared/fork-workspace-activity-window/workspace-activity-window'

export type WorkspaceActivityFilterContext = {
  workspaceActivityWindow: WorkspaceActivityWindow
  workspaceActivityCustomDays: number
  lastVisitedAtByWorktreeId: Readonly<Record<string, number>>
  workspaceActivityExitStamps: Readonly<Record<string, number>>
  selectedWorkspaceId: string | null
  selectedHostId: ExecutionHostId | null
  now: number
}

export function isSelectedActivityWorkspace(
  worktree: Pick<Worktree, 'id' | 'hostId'>,
  context: WorkspaceActivityFilterContext | undefined
): boolean {
  if (
    !context ||
    context.selectedWorkspaceId === null ||
    worktree.id !== context.selectedWorkspaceId
  ) {
    return false
  }
  // an unqualified row or an unqualified selection means "any host", matching findKnownWorktreeById:
  // local rows carry no hostId, so a strict equality check drops the open workspace off the list.
  return (
    context.selectedHostId === null ||
    worktree.hostId === undefined ||
    worktree.hostId === context.selectedHostId
  )
}

export function createActivityFilterPredicate(
  context: WorkspaceActivityFilterContext | undefined,
  repoMap: Map<string, Repo>
): ((worktree: Worktree) => boolean) | null {
  if (!context) {
    return null
  }
  const cutoff = workspaceActivityCutoff(
    context.workspaceActivityWindow,
    context.workspaceActivityCustomDays,
    context.now
  )
  if (cutoff === null) {
    return null
  }
  const stamps = [context.lastVisitedAtByWorktreeId, context.workspaceActivityExitStamps]
  return (worktree) =>
    isSelectedActivityWorkspace(worktree, context) ||
    workspaceActivityTime(worktree, stamps, repoMap.get(worktree.repoId)?.addedAt) >= cutoff
}

export function filterWorktreesByActivity(
  worktrees: Worktree[],
  context: WorkspaceActivityFilterContext | undefined,
  repoMap: Map<string, Repo>
): Worktree[] {
  const keep = createActivityFilterPredicate(context, repoMap)
  return keep ? worktrees.filter(keep) : worktrees
}
