import type { Context } from '@quirky/plugin-sdk'
import type { ScopeSnapshot } from './contracts/workstreams-scope-v1'

/** Refuses unreadable Git members before startup attempts any workspace state reads. */
export async function checkPipelineScopeProject(
  context: Context,
  projectKey: string,
  snapshot: ScopeSnapshot
): Promise<void> {
  if (!context.projects) {
    return
  }
  const catalog = await context.projects.catalog()
  const owner = catalog.projects.find((p) => `project:${p.id}` === projectKey)
  for (const member of snapshot.members) {
    if (member.kind !== 'git') {
      continue
    }
    const tree = catalog.worktrees.find((w) => `worktree:${w.id}` === member.workspaceId)
    if (
      owner &&
      tree &&
      (tree.projectId ? tree.projectId === owner.id : owner.sourceRepoIds.includes(tree.repoId))
    ) {
      continue
    }
    if (
      tree &&
      catalog.projects.some(
        (p) =>
          `project:${p.id}` !== projectKey &&
          (tree.projectId ? p.id === tree.projectId : p.sourceRepoIds.includes(tree.repoId))
      )
    ) {
      if (context.executionSnapshots.supportsScopeExecution) {
        continue
      }
      throw new Error(
        'A pipeline cannot span two projects yet. Start one run per project with "Run pipeline…" on a new workspace in each project.'
      )
    }
    throw new Error(
      `This workstream has a workspace Pipelines can't read: "${member.label}". It is probably in another project. Start one run per project with "Run pipeline…" on a new workspace in each project.`
    )
  }
}
