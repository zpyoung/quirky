import { getRuntimeTargetForFileOwner } from '@/lib/file-owner-runtime-target'
import { getFolderWorkspaceCandidateRepos } from '@/lib/folder-workspace-connection'
import { getRelativePathInsideRoot } from '@/lib/path'
import { resolveWorktreeOperationRoute } from '@/lib/worktree-operation-route'
import type { RuntimeGitContext } from '@/runtime/runtime-git-client-context'
import type { OpenFile } from '@/store/slices/editor'
import type { AppState } from '@/store/types'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host'
import { isFolderRepo } from '../../../../../shared/repo-kind'
import { parseWorkspaceKey } from '../../../../../shared/workspace-scope'
import { canUseChangesModeForFile } from '../editor-panel-file-mode'

export type GitBlameTarget = { git: RuntimeGitContext; relativePath: string }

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
  let worktreeId: string | null = scope?.type === 'worktree' ? scope.worktreeId : file.worktreeId
  let worktreePath: string | undefined
  if (scope?.type === 'folder') {
    worktreeId = null
    for (const repo of getFolderWorkspaceCandidateRepos(state, scope.folderWorkspaceId)) {
      if (
        getRepoExecutionHostId(repo) !== route.executionHostId ||
        isFolderRepo(repo) ||
        !getRelativePathInsideRoot(file.filePath, repo.path) ||
        (worktreePath && repo.path.length <= worktreePath.length)
      ) {
        continue
      }
      worktreePath = repo.path
      worktreeId =
        state.getKnownWorktreeById(`${repo.id}::${repo.path}`, route.executionHostId)?.id ?? null
    }
  } else {
    worktreePath = state.getKnownWorktreeById(worktreeId, route.executionHostId)?.path
  }
  const relativePath = worktreePath && getRelativePathInsideRoot(file.filePath, worktreePath)
  if (!worktreePath || !relativePath || (!worktreeId && target.kind === 'environment')) {
    return null
  }
  return {
    git: { target, worktreeId, worktreePath },
    relativePath
  }
}
