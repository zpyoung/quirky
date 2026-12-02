import type { AppState } from '@/store/types'
import { getProjectIdentityKey } from '../../../../shared/project-host-setup-projection'
import type { IssueRecord } from '../../../../shared/issues/issue-types'

export type LocationWorktreeState = Pick<
  AppState,
  'repos' | 'worktreesByRepo' | 'activeWorktreeId' | 'getKnownWorktreeById'
>

/** Ids of every workspace belonging to a project key: its worktrees, or the folder workspace itself. */
export function projectWorktreeIds(state: LocationWorktreeState, projectKey: string): string[] {
  if (projectKey.startsWith('folder:')) {
    return state.getKnownWorktreeById(projectKey) ? [projectKey] : []
  }
  return state.repos
    .filter((repo) => `project:${getProjectIdentityKey(repo)}` === projectKey)
    .flatMap((repo) => (state.worktreesByRepo[repo.id] ?? []).map((worktree) => worktree.id))
}

/**
 * The workspace an issue's code location resolves in, always one of the issue's own project: the
 * worktree that filed or worked it first, then the active one when it belongs to the project, then
 * any other worktree of the project. Null when the project has no workspace here.
 */
export function resolveIssueLocationWorktreeId(
  issue: IssueRecord,
  state: LocationWorktreeState
): string | null {
  const own = new Set(projectWorktreeIds(state, issue.projectKey))
  const candidates: string[] = []
  if (issue.filedBy.kind !== 'human' && issue.filedBy.worktreeId) {
    candidates.push(issue.filedBy.worktreeId)
  }
  for (const work of issue.linkedWork) {
    if (work.kind === 'worktree') {
      candidates.push(work.worktreeId)
    }
  }
  if (state.activeWorktreeId && own.has(state.activeWorktreeId)) {
    candidates.push(state.activeWorktreeId)
  }
  candidates.push(...own)
  return candidates.find((id) => state.getKnownWorktreeById(id)) ?? null
}
