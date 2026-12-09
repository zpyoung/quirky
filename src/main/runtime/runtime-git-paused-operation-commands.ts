import type { GitPausedOperationAction } from '../../shared/git-paused-operation'
import {
  readGitPausedOperation,
  updateGitPausedOperation
} from '../git/source-control/git-paused-operation'
import {
  localGitOptionsForTarget,
  normalizeRuntimeGitRelativePath,
  requireLocalRuntimeGitRoute,
  type RuntimeGitCommandHost
} from './runtime-git-command-target'

export class RuntimeGitPausedOperationCommands {
  constructor(private readonly host: RuntimeGitCommandHost) {}

  async readRuntimeGitPausedOperation(worktree: string) {
    const target = await this.host.resolveRuntimeGitTarget(worktree)
    requireLocalRuntimeGitRoute(target)
    return readGitPausedOperation(target.worktree.path, localGitOptionsForTarget(target))
  }

  async updateRuntimeGitPausedOperation(worktree: string, request: GitPausedOperationAction) {
    const target = await this.host.resolveRuntimeGitTarget(worktree)
    requireLocalRuntimeGitRoute(target)
    return updateGitPausedOperation(
      target.worktree.path,
      'path' in request
        ? { ...request, path: normalizeRuntimeGitRelativePath(request.path) }
        : request,
      localGitOptionsForTarget(target)
    )
  }
}
