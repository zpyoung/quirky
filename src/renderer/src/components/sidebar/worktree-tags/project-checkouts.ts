import { getRepoMapFromState } from '@/store/selectors'
import { getProjectHostSetupProjectionFromState } from '@/store/project-host-setup-selector'
import type { AppState } from '@/store/types'
import type { ProjectHostSetupProjection } from '../../../../../shared/project-host-setup-projection'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo
} from '../../../../../shared/project-section-grouping'
import type { Repo } from '../../../../../shared/repo-types'

let last: {
  repos: readonly Repo[]
  projection: ProjectHostSetupProjection
  keyOf: (repo: Repo) => string
  byKey: ReadonlyMap<string, readonly Repo[]>
} | null = null

/**
 * Every checkout listed under this repo's project header, on whichever host. Each host keeps its own
 * copy of the project's tags, so tagging the project writes to all of them.
 */
export function selectProjectCheckouts(
  state: Pick<AppState, 'repos'> & Partial<Pick<AppState, 'projects' | 'projectHostSetups'>>,
  repo: Repo
): readonly Repo[] {
  const { repos } = state
  const projection = getProjectHostSetupProjectionFromState(state)
  if (last?.repos !== repos || last.projection !== projection) {
    const repoMap = getRepoMapFromState(state)
    const index = buildProjectGroupingIndex({
      projects: projection.projects,
      projectHostSetups: projection.setups
    })
    const keyOf = (entry: Repo): string => getProjectGroupingForRepo(entry.id, repoMap, index).key
    const byKey = new Map<string, Repo[]>()
    for (const entry of repos) {
      const key = keyOf(entry)
      byKey.set(key, [...(byKey.get(key) ?? []), entry])
    }
    last = { repos, projection, keyOf, byKey }
  }
  return last.byKey.get(last.keyOf(repo)) ?? NO_CHECKOUTS
}

const NO_CHECKOUTS: readonly Repo[] = []
