import type { ProjectCatalog } from '@quirky/plugin-sdk'
import type { Approval } from './store/index-store'

/** Mirrors how the host decides which project a workspace belongs to. */
export function approvalOf(catalog: ProjectCatalog): Approval {
  const projects = new Map(catalog.projects.map((one) => [`project:${one.id}`, one]))
  return new Map(
    catalog.approved
      .filter((key) => !catalog.detached.includes(key))
      .map((key) => {
        const project = projects.get(key)
        const worktrees = catalog.worktrees.filter(({ repoId, projectId }) =>
          projectId ? projectId === project?.id : project?.sourceRepoIds.includes(repoId)
        )
        const own = key.startsWith('folder:') ? [key] : worktrees.map(({ id }) => `worktree:${id}`)
        return [key, new Set(own)]
      })
  )
}
