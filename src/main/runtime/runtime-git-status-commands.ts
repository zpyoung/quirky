import { switchGitScmBranch } from '../git/guarded-scm-mutations'
import type { GitHistoryOptions, GitHistoryResult } from '../../shared/git-history'
import type {
  GitConflictOperation,
  GitStagingArea,
  GitStatusResult
} from '../../shared/git-status-types'
import type { RuntimeGitCheckoutResult, RuntimeGitLocalBranches } from '../../shared/runtime-types'
import type { GitProviderStatusOptions } from '../providers/git-provider-contract'
import {
  localGitOptionsForTarget,
  normalizeRuntimeGitRelativePath,
  requireLocalRuntimeGitRoute,
  requireRuntimeGitProvider,
  type RuntimeGitCommandHost
} from './runtime-git-command-target'
import { resolveSourceControlAiEnabled } from '../../shared/source-control-ai'
import { normalizeGitDiffLegacyEncoding } from '../../shared/git-diff-legacy-encoding'

export class RuntimeGitStatusCommands {
  constructor(private readonly host: RuntimeGitCommandHost) {}

  async getRuntimeGitStatus(
    worktreeSelector: string,
    options?: GitProviderStatusOptions
  ): Promise<GitStatusResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const provider = requireRuntimeGitProvider(target)
    const status = options
      ? await provider.getStatus(target.worktree.path, options)
      : await provider.getStatus(target.worktree.path)
    const settings = this.host.getRuntimeSettings()
    return {
      ...status,
      ...(normalizeGitDiffLegacyEncoding(settings.gitDiffLegacyEncoding) === 'off'
        ? {}
        : { legacyTextPreview: true as const }),
      sourceControlAiEnabled: resolveSourceControlAiEnabled({
        settings,
        repo: target.repo
      })
    }
  }

  async getRuntimeGitSubmoduleStatus(
    worktreeSelector: string,
    submodulePath: string,
    area: GitStagingArea = 'unstaged'
  ): Promise<GitStatusResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return requireRuntimeGitProvider(target).getSubmoduleStatus(
      target.worktree.path,
      submodulePath,
      area
    )
  }

  async checkRuntimeGitIgnoredPaths(
    worktreeSelector: string,
    relativePaths: string[]
  ): Promise<string[]> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return requireRuntimeGitProvider(target).checkIgnoredPaths(
      target.worktree.path,
      relativePaths.map((path) => normalizeRuntimeGitRelativePath(path, target.worktree.path))
    )
  }

  async getRuntimeGitHistory(
    worktreeSelector: string,
    options: GitHistoryOptions = {}
  ): Promise<GitHistoryResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return requireRuntimeGitProvider(target).getHistory(target.worktree.path, options)
  }

  async getRuntimeGitConflictOperation(worktreeSelector: string): Promise<GitConflictOperation> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return requireRuntimeGitProvider(target).detectConflictOperation(target.worktree.path)
  }

  async checkoutRuntimeGitBranch(
    worktreeSelector: string,
    branch: string
  ): Promise<RuntimeGitCheckoutResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const guard = this.host.assertCheckoutIdle
    if (guard) {
      requireLocalRuntimeGitRoute(target)
      await switchGitScmBranch(target.worktree.path, branch, 'local', {
        ...localGitOptionsForTarget(target),
        assertCheckoutIdle: () => guard(target.worktree.id)
      })
    } else {
      await requireRuntimeGitProvider(target).checkoutBranch(target.worktree.path, branch)
    }
    return { ok: true, branch }
  }

  async listRuntimeGitLocalBranches(worktreeSelector: string): Promise<RuntimeGitLocalBranches> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return requireRuntimeGitProvider(target).listLocalBranches(target.worktree.path)
  }
}
