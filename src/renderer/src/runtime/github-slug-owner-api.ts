import type {
  DeleteIssueCommentBySlugArgs,
  UpdateIssueCommentBySlugArgs
} from '../../../shared/github/project-request-types'
import type { GitHubProjectMutationResult } from '../../../shared/github/project-result-types'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import type { Repo } from '../../../shared/repo-types'
import { callRuntimeRpc } from './runtime-rpc-client'
import { forgeCredentialTarget, forgeOwnerHostIdForWorkspace } from './forge-credential-target'
import { gitHubRepoParams } from './github-repo-rpc-params'

export type GitHubSlugApi = {
  updateIssueCommentBySlug: (
    args: UpdateIssueCommentBySlugArgs
  ) => Promise<GitHubProjectMutationResult>
  deleteIssueCommentBySlug: (
    args: DeleteIssueCommentBySlugArgs
  ) => Promise<GitHubProjectMutationResult>
}

type GitHubSlugMethod = keyof GitHubSlugApi
type SlugArgs<K extends GitHubSlugMethod> = Parameters<GitHubSlugApi[K]>[0]
type SlugResult<K extends GitHubSlugMethod> = Awaited<ReturnType<GitHubSlugApi[K]>>

const GITHUB_SLUG_METHODS = {
  updateIssueCommentBySlug: 'github.project.updateIssueCommentBySlug',
  deleteIssueCommentBySlug: 'github.project.deleteIssueCommentBySlug'
} as const satisfies Record<GitHubSlugMethod, string>

const GITHUB_SLUG_RPC_TIMEOUT_MS = 30_000

function runtimeGitHubSlugApi(
  target: RuntimeClientTarget,
  accountRepo: ReturnType<typeof gitHubRepoParams>
): GitHubSlugApi {
  const call =
    <K extends GitHubSlugMethod>(method: K) =>
    (args: SlugArgs<K>): Promise<SlugResult<K>> =>
      callRuntimeRpc<SlugResult<K>>(
        target,
        GITHUB_SLUG_METHODS[method],
        { ...args, accountRepo },
        { timeoutMs: GITHUB_SLUG_RPC_TIMEOUT_MS }
      )
  return {
    updateIssueCommentBySlug: call('updateIssueCommentBySlug'),
    deleteIssueCommentBySlug: call('deleteIssueCommentBySlug')
  }
}

function rejectingGitHubSlugApi(error: unknown): GitHubSlugApi {
  const reject = () => Promise.reject(error)
  return { updateIssueCommentBySlug: reject, deleteIssueCommentBySlug: reject }
}

/** The slug-addressed `gh` API on the workspace's credential owner, as the repo's chosen account. */
export function gitHubSlugApiForWorkspace(
  repo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>,
  worktree: Parameters<typeof forgeOwnerHostIdForWorkspace>[1]
): GitHubSlugApi {
  try {
    const repoOwnerExecutionHostId = forgeOwnerHostIdForWorkspace(repo, worktree)
    const target = forgeCredentialTarget({ repoOwnerExecutionHostId })
    return runtimeGitHubSlugApi(
      target,
      gitHubRepoParams(target, repo.id, {
        repoPath: repo.path,
        repoId: repo.id,
        repoOwnerExecutionHostId
      })
    )
  } catch (error) {
    // Why: callers await the call; an unknown owner must reject, never fall back to this computer.
    return rejectingGitHubSlugApi(error)
  }
}
