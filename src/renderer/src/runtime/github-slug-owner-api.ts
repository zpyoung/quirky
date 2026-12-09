import type { PreloadApi } from '../../../preload/api-types'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { GITHUB_WEB_RPC_METHODS } from '@/web/preload-api/web-github-routes'
import { callRuntimeRpc } from './runtime-rpc-client'
import { forgeCredentialTarget, forgeOwnerHostIdForWorkspace } from './forge-credential-target'

type GitHubApi = PreloadApi['gh']

export type GitHubSlugApi = Pick<GitHubApi, 'updateIssueCommentBySlug' | 'deleteIssueCommentBySlug'>

type GitHubSlugMethod = keyof GitHubSlugApi
type SlugArgs<K extends GitHubSlugMethod> = Parameters<GitHubSlugApi[K]>[0]
type SlugResult<K extends GitHubSlugMethod> = Awaited<ReturnType<GitHubSlugApi[K]>>

const GITHUB_SLUG_RPC_TIMEOUT_MS = 30_000

function runtimeGitHubSlugApi(environmentId: string): GitHubSlugApi {
  const target = { kind: 'environment', environmentId } as const
  const call =
    <K extends GitHubSlugMethod>(method: K) =>
    (args: SlugArgs<K>): Promise<SlugResult<K>> =>
      callRuntimeRpc<SlugResult<K>>(target, GITHUB_WEB_RPC_METHODS[method], args, {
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

/** The slug-addressed `gh` API on an already-resolved credential target. */
export function gitHubSlugApiForTarget(target: RuntimeClientTarget): GitHubSlugApi {
  return target.kind === 'environment' ? runtimeGitHubSlugApi(target.environmentId) : window.api.gh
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
