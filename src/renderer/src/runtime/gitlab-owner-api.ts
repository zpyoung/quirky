import { createRuntimeGitLabApi, type GitLabApi } from './runtime-gitlab-api'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from './runtime-rpc-client'
import { forgeCredentialTarget, type ForgeRepoSelector } from './forge-credential-target'

// Why: job logs outlive main's 60s `glab` timeout so its classified error reaches the caller.
export const JOB_TRACE_TIMEOUT_MS = 65_000
const GITLAB_RPC_TIMEOUT_MS = 30_000

// Why: a task source names the repo by its id on the server that published it.
function withSourceRepo(params: unknown, sourceRepoId: string | null): unknown {
  return sourceRepoId && params && typeof params === 'object' && 'repo' in params
    ? { ...params, repo: `id:${sourceRepoId}` }
    : params
}

// Why: the owner guard names a host as this client sees it; the server resolves the repo itself.
function withoutOwnerHost(params: unknown): unknown {
  if (!params || typeof params !== 'object' || !('repoOwnerExecutionHostId' in params)) {
    return params
  }
  const { repoOwnerExecutionHostId: _owner, ...rest } = params
  return rest
}

/** Names a local or `ssh:` repo to this machine's runtime by its id and owning host. */
function localRepoParams(params: unknown, selectorHostId: string | undefined): unknown {
  if (!params || typeof params !== 'object' || !('repo' in params)) {
    return params
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a `repo` field is only added by mapRepoPathArg to a repo selector's args.
  const {
    repoPath: _path,
    repoId,
    sourceContext,
    repoOwnerExecutionHostId,
    repo,
    ...rest
  } = params as ForgeRepoSelector & { repo: string }
  const source = sourceContext?.provider === 'gitlab' ? sourceContext : undefined
  const id = repoId?.trim() || source?.repoId?.trim()
  // Why the fallback: several operations name the owner only when choosing the machine.
  const repoHostId = repoOwnerExecutionHostId ?? source?.hostId ?? selectorHostId
  return { ...rest, repo: id ? `id:${id}` : repo, ...(repoHostId ? { repoHostId } : {}) }
}

function localGitLabApi(selectorHostId: string | undefined): GitLabApi {
  return createRuntimeGitLabApi({
    call: (method, params) =>
      callRuntimeRpc({ kind: 'local' }, method, localRepoParams(params, selectorHostId)),
    supportsCapability: () => Promise.resolve(true)
  })
}

function runtimeGitLabApi(environmentId: string, sourceRepoId: string | null): GitLabApi {
  const target = { kind: 'environment', environmentId } as const
  return createRuntimeGitLabApi({
    call: (method, params) =>
      callRuntimeRpc(target, method, withSourceRepo(withoutOwnerHost(params), sourceRepoId), {
        timeoutMs: method === 'gitlab.jobTrace' ? JOB_TRACE_TIMEOUT_MS : GITLAB_RPC_TIMEOUT_MS
      }),
    supportsCapability: (capability) =>
      runtimeEnvironmentSupportsCapability(environmentId, capability)
  })
}

/** The GitLab operations on the machine that holds the repo's GitLab credentials. */
export function gitLabApiFor(selector: ForgeRepoSelector): GitLabApi {
  let target: ReturnType<typeof forgeCredentialTarget>
  try {
    target = forgeCredentialTarget(selector)
  } catch (error) {
    // Why: callers chain `.then`/`await`; an unknown owner must reject, not throw synchronously.
    return createRuntimeGitLabApi({
      call: () => Promise.reject(error),
      supportsCapability: () => Promise.resolve(false)
    })
  }
  return target.kind === 'environment'
    ? runtimeGitLabApi(target.environmentId, selector.sourceContext?.repoId?.trim() || null)
    : localGitLabApi(selector.sourceContext?.hostId ?? selector.repoOwnerExecutionHostId)
}
