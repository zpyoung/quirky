import { getRuntimeTargetForFileOwner } from '@/lib/file-owner-runtime-target'
import { getRelativePathInsideRoot } from '@/lib/path'
import { resolveWorktreeOperationRoute } from '@/lib/worktree-operation-route'
import type { RuntimeGitContext } from '@/runtime/runtime-git-client-context'
import type { OpenFile } from '@/store/slices/editor'
import type { AppState } from '@/store/types'
import { parseWorkspaceKey } from '../../../../../shared/workspace-scope'
import { canUseChangesModeForFile } from '../editor-panel-file-mode'

export type GitBlameTarget = {
  git: RuntimeGitContext
  relativePath: string
  folderWorkspaceId?: string
}

export function resolveGitBlameTarget(state: AppState, file: OpenFile): GitBlameTarget | null {
  if (!canUseChangesModeForFile(file) || file.readOnly || file.mirroredFromRuntimeSession) {
    return null
  }
  const target = getRuntimeTargetForFileOwner(state, file.worktreeId, file.runtimeEnvironmentId)
  const route = resolveWorktreeOperationRoute(state, file.worktreeId)
  if (
    !target ||
    !route?.executionHostId ||
    (target.kind === 'local' && route.executionHostId !== 'local') ||
    (target.kind === 'environment' && route.runtimeEnvironmentId !== target.environmentId)
  ) {
    return null
  }
  const scope = parseWorkspaceKey(file.worktreeId)
  const folderWorkspaceId = scope?.type === 'folder' ? scope.folderWorkspaceId : undefined
  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : file.worktreeId
  const worktreePath = state.getKnownWorktreeById(worktreeId, route.executionHostId)?.path
  const relativePath = worktreePath && getRelativePathInsideRoot(file.filePath, worktreePath)
  if (!worktreePath || !relativePath) {
    return null
  }
  return {
    git: { target, worktreeId: folderWorkspaceId ? null : worktreeId, worktreePath },
    relativePath,
    folderWorkspaceId
  }
}
