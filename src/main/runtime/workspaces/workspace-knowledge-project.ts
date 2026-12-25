import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../shared/workspace-scope'
import type { WorkspaceProject } from '../../native-chat/project-knowledge/host-project-knowledge'
import { projectOfWorktree } from '../../plugins/worktree-project'
import type { RuntimeStore } from '../runtime-store-contract'

type Catalog = Pick<RuntimeStore, 'getProjects' | 'getFolderWorkspaces' | 'getWorktreeMeta'>

/** The project whose knowledge a workspace shares, under the keys plugins are granted projects by.
 *  A folder is a project of its own. Null where that can't be told for certain. */
export function workspaceKnowledgeProject(
  store: Catalog,
  workspaceId: string
): WorkspaceProject | null {
  const projects = store.getProjects?.() ?? []
  const folders = store.getFolderWorkspaces?.() ?? []
  const isLive = (key: string): boolean =>
    projects.some(({ id }) => key === `project:${id}`) ||
    folders.some(({ id }) => key === `folder:${id}`)
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    const folder = folders.find(({ id }) => id === scope.folderWorkspaceId)
    return folder ? { key: `folder:${folder.id}`, name: folder.name, repoIds: [], isLive } : null
  }
  const worktreeId = scope?.worktreeId ?? workspaceId
  const named = store.getWorktreeMeta(worktreeId)?.projectId
  const project = projectOfWorktree(projects, {
    repoId: getRepoIdFromWorktreeId(worktreeId),
    // A name left from before its repository gained a remote says nothing.
    projectId: projects.some(({ id }) => id === named) ? named : null
  })
  return project
    ? {
        key: `project:${project.id}`,
        name: project.displayName,
        repoIds: project.sourceRepoIds,
        isLive
      }
    : null
}
