import type { ProjectGroup } from '../project-group-types'
import type { Repo } from '../repo-types'
import type { Worktree } from '../worktree/types'
import type { WorktreeGroupBy } from './row-types'
import { hasOnlyWorktreesGroupedElsewhere } from '../fork-worktree-groups/empty-project-placeholder-membership'
import { isRepoHidden } from '../hidden-projects'

export function getEmptyProjectPlaceholderRepoIds(args: {
  groupBy: WorktreeGroupBy
  repos: readonly Repo[]
  worktreesByRepo: Readonly<Record<string, readonly Worktree[] | undefined>>
  visibleWorktrees: readonly Worktree[]
  filterRepoIds: readonly string[]
  projectGroups?: readonly ProjectGroup[]
}): Set<string> {
  if (args.groupBy !== 'repo') {
    return new Set()
  }

  const filterSet = args.filterRepoIds.length > 0 ? new Set(args.filterRepoIds) : null
  const visibleRepoIds = new Set(args.visibleWorktrees.map((worktree) => worktree.repoId))
  const placeholderRepoIds = new Set<string>()
  for (const repo of args.repos) {
    if (isRepoHidden(repo)) {
      continue
    }
    if (filterSet && !filterSet.has(repo.id)) {
      continue
    }
    const hasNoWorktrees = (args.worktreesByRepo[repo.id]?.length ?? 0) === 0
    // Why: workspace filters hide cards, but must not rewrite the visible
    // membership of a persisted Project Group. #8865
    const isFilteredProjectGroupMember = repo.projectGroupId != null && !visibleRepoIds.has(repo.id)
    if (
      hasNoWorktrees ||
      isFilteredProjectGroupMember ||
      hasOnlyWorktreesGroupedElsewhere(repo, args.visibleWorktrees, args.projectGroups ?? [])
    ) {
      placeholderRepoIds.add(repo.id)
    }
  }
  return placeholderRepoIds
}
