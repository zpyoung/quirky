import type { GitPausedOperationAction } from '../../shared/git-paused-operation'
import {
  readGitPausedOperation,
  updateGitPausedOperation
} from '../git/source-control/git-paused-operation'
import {
  localGitOptionsForTarget,
  requireLocalRuntimeGitRoute,
  type RuntimeGitCommandHost
} from './runtime-git-command-target'
import { normalizeRuntimeRelativePath } from './runtime-relative-paths'

export class RuntimeGitPausedOperationCommands {
  constructor(private readonly host: RuntimeGitCommandHost) {}

  async readRuntimeGitPausedOperation(worktree: string) {
    const target = await this.host.resolveRuntimeGitTarget(worktree)
    requireLocalRuntimeGitRoute(target)
    return readGitPausedOperation(target.worktree.path, localGitOptionsForTarget(target))
  }

  async updateRuntimeGitPausedOperation(
    worktree: string,
    request: GitPausedOperationAction,
    signal?: AbortSignal
  ) {
    const target = await this.host.resolveRuntimeGitTarget(worktree)
    requireLocalRuntimeGitRoute(target)
    if ('path' in request) {
      const path = normalizeRuntimeRelativePath(request.path, target.worktree.path)
      if (path === '') {
        throw new Error('invalid_relative_path')
      }
      request = { ...request, path }
    }
    return updateGitPausedOperation(target.worktree.path, request, {
      ...localGitOptionsForTarget(target),
      signal
    })
  }
}
