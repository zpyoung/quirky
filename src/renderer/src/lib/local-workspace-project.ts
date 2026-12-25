import type { AppState } from '@/store/types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { localProjectKey } from './plugin-project-menu'

export type LocalWorkspaceProject = {
  projectKey: string
  /** The workspace the way plugins name it. */
  workspaceId: string
  root: string
}

/** The project of a workspace on this Mac, or undefined when another host owns the workspace. */
export function localWorkspaceProject(
  state: Pick<AppState, 'folderWorkspaces' | 'getKnownWorktreeById' | 'repos'>,
  id: string
): LocalWorkspaceProject | undefined {
  if (id.startsWith('folder:')) {
    const folder = state.folderWorkspaces.find((f) => `folder:${f.id}` === id)
    return folder && (!folder.executionHostId || folder.executionHostId === LOCAL_EXECUTION_HOST_ID)
      ? { projectKey: id, workspaceId: id, root: folder.folderPath }
      : undefined
  }
  const tree = state.getKnownWorktreeById(id, LOCAL_EXECUTION_HOST_ID)
  const repo = tree && state.repos.find((r) => r.id === tree.repoId)
  const projectKey = repo && localProjectKey(repo)
  return projectKey ? { projectKey, workspaceId: `worktree:${id}`, root: tree.path } : undefined
}
