import { githubReadExecutionScope } from './github-read-execution-scope'
import type { GitHubOwnerRepo } from '../../shared/github/pull-request-types'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../source-control/hosted-review-git-options'
import {
  ghRepoExecOptions,
  getRemoteUrlForRepo,
  githubRepoContext,
  parseGitHubRemoteIdentity,
  type LocalGitExecOptions
} from './github-repository-identity'
import {
  effectiveGitHubRemoteHost,
  gitHubSshConfigHostAlias
} from './github-remote-identity-parsing'
import {
  authenticatedHostFromInventory,
  normalizeGitHubHost,
  readGitHubHostAuthInventory
} from './github-host-auth-inventory'
import { resolveSshConfigHostname } from './github-ssh-host-alias-resolution'
import { parseWslPath } from '../wsl'
import { isStableMissingGitRemoteError } from '../git/stable-missing-git-remote-error'
import { requireReachableGitRoute } from '../providers/execution-host-provider-dispatch'
import { getConnectionExecutionHostId } from '../../shared/execution-host'

export type GitHubEnterpriseRepoSlug = GitHubOwnerRepo & { host: string }

// Why: `gh` only ever manages github.com / GitHub Enterprise credentials, so a
// host `gh auth status` reports as logged-in is definitively a GitHub host. This
// mirrors the `glab auth status` signal GitLab self-hosted detection uses, so a
// GHES remote is still claimed by GitHub (#8312).
const HOST_AUTH_TTL_MS = 15 * 60_000
const HOST_AUTH_MISS_TTL_MS = 60_000
const HOST_AUTH_CACHE_MAX_ENTRIES = 512

type HostAuthCacheEntry = {
  authenticatedHost: string | null
  inventoryComplete: boolean
  expiresAt: number
}

const hostAuthCache = new Map<string, HostAuthCacheEntry>()
const hostAuthInFlight = new Map<string, Promise<HostAuthCacheEntry | undefined>>()

// Why: gh intentionally executes on the native host even for connection-backed
// repos, but the answer still describes that connection's runtime (it is probed
// without the repository cwd). Keying it per connection stops a local repo and
// an SSH-hosted repo at the same path from adopting each other's auth state.
function runtimeCacheKey(
  repoPath: string,
  connectionId?: string | null,
  wslDistro?: string
): string {
  if (connectionId) {
    return `connection:${connectionId}`
  }
  const resolvedDistro = wslDistro ?? parseWslPath(repoPath)?.distro
  return `local:${resolvedDistro?.toLowerCase() ?? 'host'}`
}

/** @internal - exposed for tests only */
export function _resetGitHubHostAuthCache(): void {
  hostAuthCache.clear()
  hostAuthInFlight.clear()
}

function pruneHostAuthCache(now: number): void {
  for (const [key, entry] of hostAuthCache) {
    if (entry.expiresAt <= now) {
      hostAuthCache.delete(key)
    }
  }
  while (hostAuthCache.size > HOST_AUTH_CACHE_MAX_ENTRIES) {
    const oldestKey = hostAuthCache.keys().next().value
    if (oldestKey === undefined) {
      return
    }
    hostAuthCache.delete(oldestKey)
  }
}

function createGitHubHostAuthLookup(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
) {
  const execOptions = ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions))
  const scope = `${runtimeCacheKey(repoPath, connectionId, localGitOptions.wslDistro)}\0${githubReadExecutionScope({ ghAccount: localGitOptions.ghAccount })}`
  let inventory: ReturnType<typeof readGitHubHostAuthInventory> | undefined
  // Why: provider detection and review loading can probe the same runtime at once; coalesce them so one host never spawns duplicate auth subprocesses.
  return async (host: string): Promise<HostAuthCacheEntry | undefined> => {
    const normalizedHost = normalizeGitHubHost(host)?.authority ?? host.trim().toLowerCase()
    const cacheKey = `${scope}\0${normalizedHost}`
    const now = Date.now()
    pruneHostAuthCache(now)
    const cached = hostAuthCache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
      return cached
    }
    const inFlight = hostAuthInFlight.get(cacheKey)
    if (inFlight) {
      return inFlight
    }
    const probe = (async () => {
      const result = await (inventory ??= readGitHubHostAuthInventory(execOptions))
      if (!result) {
        // Why: indeterminate (gh missing / spawn failure) is not cached so a later probe can recover.
        return undefined
      }
      const authenticatedHost = authenticatedHostFromInventory(host, result.hosts)
      const entry: HostAuthCacheEntry = {
        authenticatedHost,
        inventoryComplete: result.complete,
        expiresAt: Date.now() + (authenticatedHost ? HOST_AUTH_TTL_MS : HOST_AUTH_MISS_TTL_MS)
      }
      hostAuthCache.set(cacheKey, entry)
      pruneHostAuthCache(Date.now())
      return entry
    })()
    hostAuthInFlight.set(cacheKey, probe)
    try {
      return await probe
    } finally {
      if (hostAuthInFlight.get(cacheKey) === probe) {
        hostAuthInFlight.delete(cacheKey)
      }
    }
  }
}

async function resolveAuthenticatedGitHubHost(
  host: string,
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<string | null | undefined> {
  const result = await createGitHubHostAuthLookup(repoPath, connectionId, localGitOptions)(host)
  return result?.authenticatedHost
}

/** Keep the candidate when the runtime's auth inventory could not be read. */
export async function hasPossibleGitHubEnterpriseHost(
  hosts: ReadonlySet<string>,
  repoPath: string,
  localGitOptions: LocalGitExecOptions
): Promise<boolean> {
  if (hosts.size === 0) {
    return false
  }
  const lookup = createGitHubHostAuthLookup(repoPath, null, localGitOptions)
  for (const host of hosts) {
    const entry = await lookup(host)
    if (!entry?.inventoryComplete || entry.authenticatedHost) {
      return true
    }
  }
  return false
}

/**
 * Whether `gh` is authenticated to `host` from the repository's own runtime.
 *
 * The probe inventories gh's configured hosts and matches `host` locally. It
 * deliberately does not pass an untrusted remote host to gh because ambient
 * enterprise tokens could otherwise be sent to that host during validation.
 * Cached briefly per runtime+host so provider-detection polling stays cheap.
 */
export async function isGitHubHostAuthenticated(
  host: string,
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<boolean> {
  return Boolean(
    await resolveAuthenticatedGitHubHost(host, repoPath, connectionId, localGitOptions)
  )
}

/** Safely validate a project-selected host without giving the untrusted host
 * to gh. Global project calls have no repository cwd, so they use native gh. */
export function isGitHubHostAuthenticatedForGlobalCli(host: string): Promise<boolean> {
  return isGitHubHostAuthenticated(host, '', 'project-host-validation')
}

/**
 * Resolve owner/repo for a GitHub Enterprise Server remote — a custom host the
 * user is gh-authenticated to. Returns null for github.com (already handled by
 * {@link getOwnerRepo}) and for hosts gh is not logged in to
 * (self-hosted GitLab and other forges), so GHES routes to the GitHub provider
 * without a GitHub provider stealing another forge's remote.
 */
export async function getEnterpriseGitHubRepoSlugForRemote(
  repoPath: string,
  remoteName: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {},
  requireVerifiedSshProbe = false
): Promise<GitHubEnterpriseRepoSlug | null | undefined> {
  const localGitOptions = getHostedReviewLocalGitOptions(options)
  const context = githubRepoContext(repoPath, connectionId, localGitOptions)
  if (requireVerifiedSshProbe) {
    requireReachableGitRoute(getConnectionExecutionHostId(connectionId))
  }
  let remoteUrl: string | null
  try {
    remoteUrl = await getRemoteUrlForRepo(context, remoteName)
  } catch (error) {
    if (requireVerifiedSshProbe && connectionId && !isStableMissingGitRemoteError(error)) {
      throw error
    }
    return null
  }
  if (requireVerifiedSshProbe && !remoteUrl) {
    requireReachableGitRoute(getConnectionExecutionHostId(connectionId))
  }
  const identity = remoteUrl ? parseGitHubRemoteIdentity(remoteUrl) : null
  if (!identity) {
    return null
  }
  // Why: GHES routing needs the effective host behind an SSH alias.
  let effectiveHost = identity.host
  const aliasHost = remoteUrl ? gitHubSshConfigHostAlias(remoteUrl) : null
  if (aliasHost) {
    const { hostname, resolved } = await resolveSshConfigHostname(aliasHost, context)
    if (!resolved || !hostname) {
      if (requireVerifiedSshProbe && connectionId) {
        throw new Error('Remote repository identity is unverifiable.')
      }
      const authenticatedLiteralHost = await resolveAuthenticatedGitHubHost(
        identity.host,
        repoPath,
        connectionId,
        localGitOptions
      )
      return authenticatedLiteralHost
        ? { owner: identity.owner, repo: identity.repo, host: authenticatedLiteralHost }
        : undefined
    }
    effectiveHost = effectiveGitHubRemoteHost(identity.host, hostname)
  }
  if (effectiveHost === 'github.com') {
    return null
  }
  const authenticatedHost = await resolveAuthenticatedGitHubHost(
    effectiveHost,
    repoPath,
    connectionId,
    localGitOptions
  )
  if (authenticatedHost === undefined) {
    return undefined
  }
  return authenticatedHost
    ? { owner: identity.owner, repo: identity.repo, host: authenticatedHost }
    : null
}

export async function getEnterpriseGitHubRepoSlug(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {},
  requireVerifiedSshProbe = false
): Promise<GitHubEnterpriseRepoSlug | null | undefined> {
  return getEnterpriseGitHubRepoSlugForRemote(
    repoPath,
    'origin',
    connectionId,
    options,
    requireVerifiedSshProbe
  )
}
