import type {
  CreateHostedReviewInput,
  CreateHostedReviewResult,
  CreateStackedHostedReviewInput,
  CreateStackedHostedReviewResult,
  HostedReviewCreationEligibility,
  HostedReviewCreationEligibilityArgs,
  HostedReviewInfo
} from '../../shared/hosted-review'
import type { GitHubOwnerRepo } from '../../shared/github/pull-request-types'
import type {
  GitHubPRRefreshReason,
  PRRefreshOutcome
} from '../../shared/github/pull-request-refresh-types'
import type { Repo } from '../../shared/repo-types'
import { getRepoSshConnectionId } from '../../shared/execution-host'
import { getWorktreeSharedLinkPaths } from '../git/worktree-shared-directories'
import {
  getPRForBranchOutcome,
  getRepoSlug,
  getRepoUpstream,
  type GitHubPRBranchLookupOptions
} from '../github/client'
import { admissionTierForRefreshReason } from '../github/pr-refresh-candidate-policy'
import type { GitAdmissionTier } from '../git/command-runner/git-exec-options'
import { getHostedReviewForBranch } from '../source-control/hosted-review'
import {
  getRepoHostedReviewExecutionHostId,
  hostedReviewSshConnectionId
} from '../source-control/hosted-review-execution-host'
import {
  createHostedReview,
  getHostedReviewCreationEligibility
} from '../source-control/hosted-review-creation'
import type { HostedReviewExecutionOptions } from '../source-control/hosted-review-git-options'
import { createStackedHostedReview } from '../source-control/stacked-hosted-review-creation'
import type { RuntimeRepoSelector } from './runtime-repo-selector'

type HostedReviewTargetArgs = { repoSelector: RuntimeRepoSelector; worktreeSelector?: string }

type RuntimeHostedReviewCommandsDeps = {
  resolveRepo: (selector: RuntimeRepoSelector) => Promise<Repo>
  resolveTarget: (args: HostedReviewTargetArgs) => Promise<{ repo: Repo; repoPath: string }>
  getExecutionOptions: (
    repo: Repo,
    admissionTier?: GitAdmissionTier
  ) => HostedReviewExecutionOptions | undefined
  recordCreated: (repoId: string, number: number, url: string) => void
}

// Why: the dirty preflight must not count Quirky's own shared symlinks as user work. SSH creation
// never makes them, and reading `repo.path` here would open an unrelated local `quirky.yaml`.
function withSharedLinkPaths(
  repo: Repo,
  options: HostedReviewExecutionOptions | undefined
): HostedReviewExecutionOptions | undefined {
  const sharedLinkPaths = getRepoSshConnectionId(repo) ? [] : getWorktreeSharedLinkPaths(repo)
  return sharedLinkPaths.length > 0 ? { ...options, sharedLinkPaths } : options
}

export class RuntimeHostedReviewCommands {
  constructor(private readonly deps: RuntimeHostedReviewCommandsDeps) {}

  async getRepoSlug(repoSelector: RuntimeRepoSelector): Promise<GitHubOwnerRepo | null> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const options = this.deps.getExecutionOptions(repo)
    const connectionId = hostedReviewSshConnectionId(getRepoHostedReviewExecutionHostId(repo))
    return options
      ? getRepoSlug(repo.path, connectionId, options)
      : getRepoSlug(repo.path, connectionId)
  }

  async getRepoUpstream(repoSelector: RuntimeRepoSelector): Promise<GitHubOwnerRepo | null> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const options = this.deps.getExecutionOptions(repo)
    const connectionId = hostedReviewSshConnectionId(getRepoHostedReviewExecutionHostId(repo))
    return options
      ? getRepoUpstream(repo.path, connectionId, options)
      : getRepoUpstream(repo.path, connectionId)
  }

  async getRepoPRForBranch(
    repoSelector: RuntimeRepoSelector,
    branch: string,
    linkedPRNumber?: number | null,
    fallbackPRNumber?: number | null,
    acceptMergedFallbackPR?: boolean,
    currentHeadOid?: string | null,
    reason?: GitHubPRRefreshReason,
    linkedPRUrl?: string
  ): Promise<PRRefreshOutcome> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const lookupOptions: GitHubPRBranchLookupOptions = {
      ...this.deps.getExecutionOptions(
        repo,
        reason ? admissionTierForRefreshReason(reason) : undefined
      )
    }
    if (acceptMergedFallbackPR === true) {
      lookupOptions.acceptMergedFallbackPR = true
    }
    if (typeof currentHeadOid === 'string' && currentHeadOid.trim().length > 0) {
      lookupOptions.currentHeadOid = currentHeadOid.trim()
    }
    if (linkedPRUrl) {
      lookupOptions.linkedPRUrl = linkedPRUrl
    }
    const lookupOptionArgs: [] | [GitHubPRBranchLookupOptions] =
      Object.keys(lookupOptions).length > 0 ? [lookupOptions] : []
    const outcome = await getPRForBranchOutcome(
      repo.path,
      branch,
      linkedPRNumber ?? null,
      hostedReviewSshConnectionId(getRepoHostedReviewExecutionHostId(repo)),
      linkedPRNumber == null ? (fallbackPRNumber ?? null) : null,
      ...lookupOptionArgs
    )
    if (outcome.kind === 'found') {
      this.deps.recordCreated(repo.id, outcome.pr.number, outcome.pr.url)
    }
    return outcome
  }

  async getHostedReviewForBranch(args: {
    repoSelector: RuntimeRepoSelector
    branch: string
    admissionTier?: GitAdmissionTier
    currentHeadOid?: string | null
    active?: boolean
    force?: boolean
    linkedGitHubPR?: number | null
    fallbackGitHubPR?: number | null
    linkedGitLabMR?: number | null
  }): Promise<HostedReviewInfo | null> {
    const repo = await this.deps.resolveRepo(args.repoSelector)
    const executionOptions = this.deps.getExecutionOptions(repo, args.admissionTier ?? 'background')
    const review = await getHostedReviewForBranch({
      repoPath: repo.path,
      executionHostId: getRepoHostedReviewExecutionHostId(repo),
      branch: args.branch,
      currentHeadOid: args.currentHeadOid ?? null,
      ...(args.active === true ? { active: true } : {}),
      ...(args.force === true ? { force: true } : {}),
      linkedGitHubPR: args.linkedGitHubPR ?? null,
      fallbackGitHubPR: args.linkedGitHubPR == null ? (args.fallbackGitHubPR ?? null) : null,
      linkedGitLabMR: args.linkedGitLabMR ?? null,
      ...executionOptions
    })
    if (review?.provider === 'github') {
      this.deps.recordCreated(repo.id, review.number, review.url)
    }
    return review
  }

  async getHostedReviewCreationEligibility(
    args: Omit<HostedReviewCreationEligibilityArgs, 'repoPath'> & HostedReviewTargetArgs
  ): Promise<HostedReviewCreationEligibility> {
    const { repo, repoPath } = await this.deps.resolveTarget(args)
    const executionOptions = this.deps.getExecutionOptions(repo, 'interactive')
    return getHostedReviewCreationEligibility({
      repoPath,
      executionHostId: getRepoHostedReviewExecutionHostId(repo),
      branch: args.branch,
      base: args.base ?? null,
      hasUncommittedChanges: args.hasUncommittedChanges,
      hasUpstream: args.hasUpstream,
      ahead: args.ahead,
      behind: args.behind,
      linkedGitHubPR: args.linkedGitHubPR ?? null,
      fallbackGitHubPR: args.linkedGitHubPR == null ? (args.fallbackGitHubPR ?? null) : null,
      linkedGitLabMR: args.linkedGitLabMR ?? null,
      currentHeadOid: args.currentHeadOid ?? null,
      ...executionOptions
    })
  }

  async createHostedReview(
    args: CreateHostedReviewInput & HostedReviewTargetArgs
  ): Promise<CreateHostedReviewResult> {
    const { repo, repoPath } = await this.deps.resolveTarget(args)
    const executionOptions = withSharedLinkPaths(
      repo,
      this.deps.getExecutionOptions(repo, 'interactive')
    )
    const input = {
      provider: args.provider,
      base: args.base,
      head: args.head,
      title: args.title,
      body: args.body,
      draft: args.draft,
      ...(args.useTemplate !== undefined ? { useTemplate: args.useTemplate } : {})
    }
    const executionHostId = getRepoHostedReviewExecutionHostId(repo)
    const result = executionOptions
      ? await createHostedReview(repoPath, input, executionHostId, executionOptions)
      : await createHostedReview(repoPath, input, executionHostId)
    if (result.ok) {
      this.deps.recordCreated(repo.id, result.number, result.url)
    }
    return result
  }

  async createStackedHostedReview(
    args: CreateStackedHostedReviewInput & HostedReviewTargetArgs
  ): Promise<CreateStackedHostedReviewResult> {
    const { repo, repoPath } = await this.deps.resolveTarget(args)
    const executionOptions = withSharedLinkPaths(
      repo,
      this.deps.getExecutionOptions(repo, 'interactive')
    )
    const result = await createStackedHostedReview(
      repoPath,
      {
        provider: args.provider,
        base: args.base,
        head: args.head,
        title: args.title,
        body: args.body,
        draft: args.draft,
        ...(args.useTemplate !== undefined ? { useTemplate: args.useTemplate } : {})
      },
      getRepoHostedReviewExecutionHostId(repo),
      executionOptions ?? {}
    )
    if (result.ok) {
      this.deps.recordCreated(repo.id, result.number, result.url)
    }
    return result
  }
}
