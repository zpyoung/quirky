import type {
  DeleteIssueCommentBySlugArgs,
  UpdateIssueCommentBySlugArgs
} from '../../../shared/github/project-request-types'
import type { GitHubProjectMutationResult } from '../../../shared/github/project-result-types'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { callRuntimeRpc } from './runtime-rpc-client'
import { forgeCredentialTarget, forgeOwnerHostIdForWorkspace } from './forge-credential-target'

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

function runtimeGitHubSlugApi(target: RuntimeClientTarget): GitHubSlugApi {
  const call =
    <K extends GitHubSlugMethod>(method: K) =>
    (args: SlugArgs<K>): Promise<SlugResult<K>> =>
      callRuntimeRpc<SlugResult<K>>(target, GITHUB_SLUG_METHODS[method], args, {
        timeoutMs: GITHUB_SLUG_RPC_TIMEOUT_MS
      })
  return {
    updateIssueCommentBySlug: call('updateIssueCommentBySlug'),
    deleteIssueCommentBySlug: call('deleteIssueCommentBySlug')
  }
}

function rejectingGitHubSlugApi(error: unknown): GitHubSlugApi {
  const reject = () => Promise.reject(error)
  return { updateIssueCommentBySlug: reject, deleteIssueCommentBySlug: reject }
}

/** The slug-addressed GitHub API on an already-resolved credential target. */
export function gitHubSlugApiForTarget(target: RuntimeClientTarget): GitHubSlugApi {
  return runtimeGitHubSlugApi(target)
}

/** The slug-addressed `gh` API on the machine that owns this workspace's GitHub credentials. */
export function gitHubSlugApiForWorkspace(
  ...workspace: Parameters<typeof forgeOwnerHostIdForWorkspace>
): GitHubSlugApi {
  let target: RuntimeClientTarget
  try {
    target = forgeCredentialTarget({
      repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(...workspace)
    })
  } catch (error) {
    // Why: callers await the call; an unknown owner must reject, never fall back to this computer.
    return rejectingGitHubSlugApi(error)
  }
  return gitHubSlugApiForTarget(target)
}
