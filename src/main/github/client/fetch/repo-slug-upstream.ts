import { ghExecFileAsync, acquire, release, type OwnerRepo } from '../../gh-utils'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../../../source-control/hosted-review-git-options'
import {
  getGitHubApiRepositoryForRemote,
  getOriginGitHubApiRepository,
  githubRepositorySlugArg,
  resolveGitHubRepoExecution,
  type GitHubApiRepository,
  type GitHubRepoExecOptions
} from '../../github-api-repository'
import { hostedReviewLocalGitOptionArgs, sameOwnerRepo } from './../github-exec-scope'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
export async function getRepoSlug(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<GitHubApiRepository | null> {
  return getOriginGitHubApiRepository(
    repoPath,
    connectionId,
    getHostedReviewLocalGitOptions(options)
  )
}

async function queryGitHubForkParent(
  origin: GitHubApiRepository,
  ghOptions: GitHubRepoExecOptions,
  signal?: AbortSignal
): Promise<OwnerRepo | null | undefined> {
  // Why: cap this best-effort lookup so a stalled gh process can't hold up repo creation or fork sync.
  const timeoutSignal = abortSignalWithTimeout(signal, 10_000)
  let acquired = false
  try {
    await acquire(timeoutSignal)
    acquired = true
    // Why: positional slugs bypass the runner's --repo qualifier, so the slug
    // itself must carry the Enterprise host.
    const { stdout } = await ghExecFileAsync(
      ['repo', 'view', githubRepositorySlugArg(origin), '--json', 'isFork,parent'],
      { ...ghOptions, timeout: 10_000, signal: timeoutSignal }
    )
    const data = JSON.parse(stdout) as {
      isFork?: boolean
      parent?: { name?: string; owner?: { login?: string } } | null
    }
    const owner = data.parent?.owner?.login
    const repo = data.parent?.name
    // Why: a fork parent lives on the same server as the fork.
    return data.isFork && owner && repo
      ? { owner, repo, ...(origin.host ? { host: origin.host } : {}) }
      : null
  } finally {
    if (acquired) {
      release()
    }
  }
}

/** Authoritative GitHub parent lookup for origin without trusting the local upstream remote. */
export async function fetchGitHubForkParent(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions & { signal?: AbortSignal } = {}
): Promise<OwnerRepo | null> {
  try {
    const localGitOptions = hostedReviewLocalGitOptionArgs(options)[0] ?? {}
    const { ownerRepo: origin, ghOptions } = await resolveGitHubRepoExecution(
      repoPath,
      undefined,
      connectionId,
      localGitOptions
    )
    if (!origin) {
      return null
    }
    return (await queryGitHubForkParent(origin, ghOptions, options.signal)) ?? null
  } catch {
    return null
  }
}

/**
 * Resolve a fork's upstream/parent owner/repo, or null when not a fork.
 * Why: drives the fork indicator, and a same-name fork's avatar prefers the
 * upstream owner (a renamed fork keeps its own owner).
 * Best-effort: any failure (offline, unauthed, non-GitHub) resolves to null.
 */
export async function getRepoUpstream(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<OwnerRepo | null> {
  const localGitArgs = hostedReviewLocalGitOptionArgs(options)
  const localGitOptions = localGitArgs[0] ?? {}
  const { ownerRepo: origin, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    undefined,
    connectionId,
    localGitOptions
  )
  if (!origin) {
    return null
  }
  const upstreamRemote = await getGitHubApiRepositoryForRemote(
    repoPath,
    'upstream',
    connectionId,
    localGitOptions
  )
  if (upstreamRemote && !sameOwnerRepo(upstreamRemote, origin)) {
    return upstreamRemote
  }
  try {
    return (await queryGitHubForkParent(origin, ghOptions)) ?? null
  } catch {
    return null
  }
}
