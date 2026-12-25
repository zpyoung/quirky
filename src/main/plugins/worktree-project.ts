import type { PluginProjectCatalog } from '../../shared/plugins/project-catalog'

type CatalogProject = Pick<PluginProjectCatalog['projects'][number], 'id' | 'sourceRepoIds'>

/** The project a worktree belongs to: the one it names, or the only one that holds its repository. */
export function projectOfWorktree<Project extends CatalogProject>(
  projects: readonly Project[],
  { projectId, repoId }: { projectId?: string | null; repoId: string }
): Project | undefined {
  const holding = projects.filter(({ sourceRepoIds }) => sourceRepoIds.includes(repoId))
  if (projectId) {
    return holding.find(({ id }) => id === projectId)
  }
  return holding.length === 1 ? holding[0] : undefined
}
