import type { AppState } from '../types'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { getFolderWorkspaceConnectionId } from '@/lib/folder-workspace-connection'
import { getIndexedRepoMap, getIndexedWorktreeMap } from '../worktree-repo-index'

export function resolveCreatedTabShellOverride(
  explicitShellOverride: string | undefined,
  isRemoteWorktree: boolean
): string | undefined {
  return isRemoteWorktree ? undefined : explicitShellOverride
}

export function worktreeUsesRemoteConnection(
  state: Pick<AppState, 'folderWorkspaces' | 'projectGroups' | 'repos' | 'worktreesByRepo'>,
  worktreeId: string
): boolean {
  const parsedWorkspaceKey = parseWorkspaceKey(worktreeId)
  if (parsedWorkspaceKey?.type === 'folder') {
    return Boolean(getFolderWorkspaceConnectionId(state, parsedWorkspaceKey.folderWorkspaceId))
  }
  const repoMap = getIndexedRepoMap(state.repos)
  const directRepo = repoMap.get(getRepoIdFromWorktreeId(worktreeId))
  if (directRepo) {
    return Boolean(directRepo.connectionId)
  }
  const worktree = getIndexedWorktreeMap(state.worktreesByRepo).get(worktreeId)
  const repo = worktree ? repoMap.get(worktree.repoId) : null
  return Boolean(repo?.connectionId)
}

export function getRemoteConnectionIdForWorktree(
  state: Pick<AppState, 'folderWorkspaces' | 'projectGroups' | 'repos' | 'worktreesByRepo'>,
  worktreeId: string
): string | null {
  const parsedWorkspaceKey = parseWorkspaceKey(worktreeId)
  if (parsedWorkspaceKey?.type === 'folder') {
    return getFolderWorkspaceConnectionId(state, parsedWorkspaceKey.folderWorkspaceId) ?? null
  }
  const repoMap = getIndexedRepoMap(state.repos)
  const directRepo = repoMap.get(getRepoIdFromWorktreeId(worktreeId))
  if (directRepo) {
    return directRepo.connectionId?.trim() || null
  }
  const worktree = getIndexedWorktreeMap(state.worktreesByRepo).get(worktreeId)
  const repo = worktree ? repoMap.get(worktree.repoId) : null
  return repo?.connectionId?.trim() || null
}
