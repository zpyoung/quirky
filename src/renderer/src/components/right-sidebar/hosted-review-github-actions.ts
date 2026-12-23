import { gitHubRepoParams } from '@/runtime/github-repo-rpc-params'
import { normalizePRHeadSha } from '../../../../shared/github/pull-request-head-sha'
import type { GitHubPRActionResult } from '../../../../shared/github/pull-request-types'
import type { GitHubPRMergeMethod, PRInfo } from '../../../../shared/github/pull-request-types'
import type { Repo } from '../../../../shared/repo-types'
import { getRepoExecutionHostId, parseExecutionHostId } from '../../../../shared/execution-host'
import {
  GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY,
  GITHUB_MARK_PR_READY_UPDATE_REQUIRED_MESSAGE
} from '../../../../shared/protocol-version'
import { assertRuntimeEnvironmentCapability, callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { mergeHeadFenceWarning } from '@/runtime/merge-head-fence-warning'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

type GitHubPRRepo = PRInfo['prRepo']

function gitHubRepoParamsForRow(target: RuntimeClientTarget, repo: Repo) {
  return gitHubRepoParams(target, repo.id, { repoPath: repo.path, repoId: repo.id })
}

// Why: runtime-host projects mirror server paths into the desktop store, but this machine's
// runtime only trusts its own local/SSH repo registrations.
function getGitHubActionTarget(repo: Repo): RuntimeClientTarget {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  return host?.kind === 'runtime'
    ? { kind: 'environment', environmentId: host.environmentId }
    : { kind: 'local' }
}

export function getGitHubMergeHeadFenceWarning(repo: Repo): Promise<string | null> {
  return mergeHeadFenceWarning(getGitHubActionTarget(repo))
}

export async function mergeGitHubHostedReview(args: {
  repo: Repo
  prNumber: number
  method: GitHubPRMergeMethod
  prRepo?: GitHubPRRepo | null
  expectedHeadSha: string | null
}): Promise<GitHubPRActionResult> {
  const target = getGitHubActionTarget(args.repo)
  return callRuntimeRpc<GitHubPRActionResult>(
    target,
    'github.mergePR',
    {
      ...gitHubRepoParamsForRow(target, args.repo),
      prNumber: args.prNumber,
      method: args.method,
      prRepo: args.prRepo ?? null,
      expectedHeadSha: normalizePRHeadSha(args.expectedHeadSha) ?? null
    },
    // Why: GitHub stack merges can run asynchronously for several minutes.
    { timeoutMs: 4 * 60_000 }
  )
}

export async function setGitHubHostedReviewAutoMerge(args: {
  repo: Repo
  prNumber: number
  enabled: boolean
  method?: GitHubPRMergeMethod
  prRepo?: GitHubPRRepo | null
  expectedHeadSha?: string | null
}): Promise<GitHubPRActionResult> {
  const target = getGitHubActionTarget(args.repo)
  return callRuntimeRpc<GitHubPRActionResult>(
    target,
    'github.setPRAutoMerge',
    {
      ...gitHubRepoParamsForRow(target, args.repo),
      prNumber: args.prNumber,
      enabled: args.enabled,
      method: args.method,
      prRepo: args.prRepo ?? null,
      expectedHeadSha: normalizePRHeadSha(args.expectedHeadSha) ?? null
    },
    { timeoutMs: 30_000 }
  )
}

export async function updateGitHubHostedReviewTitle(args: {
  repo: Repo
  prNumber: number
  title: string
  prRepo?: GitHubPRRepo | null
}): Promise<boolean> {
  const target = getGitHubActionTarget(args.repo)
  return callRuntimeRpc<boolean>(
    target,
    'github.updatePRTitle',
    {
      ...gitHubRepoParamsForRow(target, args.repo),
      prNumber: args.prNumber,
      title: args.title,
      prRepo: args.prRepo ?? null
    },
    { timeoutMs: 30_000 }
  )
}

export async function updateGitHubHostedReviewState(args: {
  repo: Repo
  prNumber: number
  nextState: 'open' | 'closed'
  prRepo?: GitHubPRRepo | null
}): Promise<GitHubPRActionResult> {
  const target = getGitHubActionTarget(args.repo)
  return callRuntimeRpc<GitHubPRActionResult>(
    target,
    'github.updatePRState',
    {
      ...gitHubRepoParamsForRow(target, args.repo),
      prNumber: args.prNumber,
      prRepo: args.prRepo ?? null,
      updates: { state: args.nextState }
    },
    { timeoutMs: 30_000 }
  )
}

export async function markGitHubHostedReviewReadyForReview(args: {
  repo: Repo
  prNumber: number
  prRepo?: GitHubPRRepo | null
}): Promise<GitHubPRActionResult> {
  const target = getGitHubActionTarget(args.repo)
  if (target.kind === 'environment') {
    await assertRuntimeEnvironmentCapability(
      target.environmentId,
      GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY,
      GITHUB_MARK_PR_READY_UPDATE_REQUIRED_MESSAGE
    )
  }
  return callRuntimeRpc<GitHubPRActionResult>(
    target,
    'github.markPRReadyForReview',
    {
      ...gitHubRepoParamsForRow(target, args.repo),
      prNumber: args.prNumber,
      prRepo: args.prRepo ?? null
    },
    { timeoutMs: 30_000 }
  )
}
