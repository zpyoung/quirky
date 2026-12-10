import {
  getWorktreeExecutionHostId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from './execution-host'
import type { Repo } from './repo-types'

type ProjectVisibility = Pick<Repo, 'id' | 'hiddenAt' | 'executionHostId' | 'connectionId'>
type WorkspaceOwner = { repoId: string; hostId?: string | null }

export function isRepoHidden(repo: Pick<Repo, 'hiddenAt'>): boolean {
  return Number.isFinite(repo.hiddenAt)
}

export function visibleProjects<T extends Pick<Repo, 'hiddenAt'>>(
  repos: readonly T[]
): readonly T[] {
  return repos.some(isRepoHidden) ? repos.filter((repo) => !isRepoHidden(repo)) : repos
}

const allVisible = { isHidden: () => false, filterIds: (ids: readonly string[]) => ids }

export type HiddenProjects = {
  isHidden: (row: WorkspaceOwner) => boolean
  filterIds: (ids: readonly string[]) => readonly string[]
}

export function indexHiddenProjects(
  repos: Iterable<ProjectVisibility>,
  defaultHostId: ExecutionHostId
): HiddenProjects {
  const hiddenHosts = new Map<string, Set<ExecutionHostId>>()
  const visibleIds = new Set<string>()
  for (const repo of repos) {
    if (!isRepoHidden(repo)) {
      visibleIds.add(repo.id)
      continue
    }
    const hosts = hiddenHosts.get(repo.id) ?? new Set<ExecutionHostId>()
    hosts.add(getWorktreeExecutionHostId({}, repo, defaultHostId))
    hiddenHosts.set(repo.id, hosts)
  }
  return hiddenHosts.size === 0
    ? allVisible
    : {
        isHidden: ({ repoId, hostId }) => {
          const hosts = hiddenHosts.get(repoId)
          return (
            hosts !== undefined &&
            (hosts.has(normalizeExecutionHostId(hostId) ?? defaultHostId) ||
              (!hostId && !visibleIds.has(repoId)))
          )
        },
        filterIds: (ids) => {
          const listed = (id: string): boolean => visibleIds.has(id) || !hiddenHosts.has(id)
          return ids.every(listed) ? ids : ids.filter(listed)
        }
      }
}
