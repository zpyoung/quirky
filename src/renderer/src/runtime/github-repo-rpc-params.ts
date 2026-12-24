import type { ForgeRepoSelector } from './forge-credential-target'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'

export type GitHubRepoRpcParams = { repo: string; repoHostId?: string }

/** Names a local or `ssh:` repo to this machine's runtime by checkout path and owning host. */
export function localGitHubRepoParams({
  repoPath,
  repoId,
  sourceContext,
  repoOwnerExecutionHostId
}: ForgeRepoSelector): GitHubRepoRpcParams {
  const sourceHostId = sourceContext?.provider === 'github' ? sourceContext.hostId : undefined
  if (sourceHostId && repoOwnerExecutionHostId && sourceHostId !== repoOwnerExecutionHostId) {
    throw new Error('Access denied: GitHub source host does not match repository host')
  }
  const hostId = repoOwnerExecutionHostId ?? sourceHostId
  return {
    // Why the path first: one project id can be checked out on several hosts.
    repo: repoPath ? `path:${repoPath}` : `id:${repoId ?? ''}`,
    ...(hostId ? { repoHostId: hostId } : {})
  }
}

/** The repo fields a `github.*` method takes: a paired server knows its own id, this machine the path. */
export function gitHubRepoParams(
  target: RuntimeClientTarget,
  runtimeRepoId: string | undefined,
  local: ForgeRepoSelector
): GitHubRepoRpcParams | { repo: string | undefined } {
  return target.kind === 'environment' ? { repo: runtimeRepoId } : localGitHubRepoParams(local)
}
