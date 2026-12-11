import { parseGitRemoteVerboseOutput } from '../../shared/git-remote-identity'
import { isDefaultGitHubHost } from '../../shared/github/repository-identity-key'
import { isUnresolvedSshHostAlias } from '../../shared/git-remote-host-alias'
import {
  hasPossibleGitHubEnterpriseHost,
  isGitHubHostAuthenticated
} from '../github/github-enterprise-repository'
import {
  gitHubSshConfigHostAlias,
  parseGitHubRemoteIdentity
} from '../github/github-remote-identity-parsing'
import { resolveSshConfigHostname } from '../github/github-ssh-host-alias-resolution'
import { parseGitLabProjectRef } from '../gitlab/project-ref-parser'
import { getGlabKnownHosts, getGlabPartialHosts } from '../gitlab/gitlab-known-host-probe'
import { REMOTE_URL_PROBE_TIMEOUT_MS } from './remote-url-probe'
import { gitExecFileAsync } from './runner'
import type { RemoteRefLocalGitOptions } from './remote-ref-probe-cache'

/** Undefined means SSH could not rule out a GitHub source. */
async function githubCandidateHost(
  repoPath: string,
  url: string,
  localGitOptions: RemoteRefLocalGitOptions
): Promise<string | null | undefined> {
  // Why: the identity parser expects a user, but OpenSSH can supply it for an SCP-style remote.
  const userlessScp = /^([^@:/\\\s]+):(?!\/\/)(\S+)$/.exec(url)
  const transportUrl =
    userlessScp && !/^[a-z]:[/\\]/i.test(url)
      ? `git@${userlessScp[1]}:${userlessScp[2].replace(/^\/+/, '')}`
      : url
  const identity = parseGitHubRemoteIdentity(transportUrl)
  if (!identity) {
    return null
  }
  const alias = gitHubSshConfigHostAlias(transportUrl)
  if (!alias || isDefaultGitHubHost(identity.host)) {
    return identity.host
  }
  if (!/^[a-z0-9_][a-z0-9_.-]*$/i.test(alias)) {
    return undefined
  }
  const { hostname } = await resolveSshConfigHostname(alias, { repoPath, ...localGitOptions })
  return !hostname || isUnresolvedSshHostAlias(hostname) ? undefined : hostname
}

/** Call only after the requested provider found no usable source; unknown is never exclusion evidence. */
export async function isTaskRepositoryIneligible(
  repoPath: string,
  provider: 'github' | 'gitlab',
  connectionId?: string | null,
  localGitOptions: RemoteRefLocalGitOptions = {}
): Promise<boolean> {
  if (connectionId) {
    return false
  }
  try {
    // Read the complete current set: a cached primary remote cannot rule out a matching upstream or extra remote.
    const { stdout } = await gitExecFileAsync(['remote', '-v'], {
      cwd: repoPath,
      timeout: REMOTE_URL_PROBE_TIMEOUT_MS,
      ...localGitOptions
    })
    const remotes = parseGitRemoteVerboseOutput(stdout)
    if (remotes.length === 0) {
      return false
    }
    if (provider === 'github') {
      if (
        remotes.some(({ url }) => {
          const identity = parseGitHubRemoteIdentity(url)
          return identity?.host && isDefaultGitHubHost(identity.host)
        })
      ) {
        return false
      }
      const defaultOther = remotes.filter(({ url }) => !parseGitLabProjectRef(url))
      const knownHosts =
        defaultOther.length > 0 ? await getGlabKnownHosts(null, localGitOptions) : []
      const partialHosts = getGlabPartialHosts(null, localGitOptions)
      const otherRemotes = defaultOther.filter(
        ({ url }) =>
          !parseGitLabProjectRef(url, knownHosts) && !parseGitLabProjectRef(url, partialHosts)
      )
      if (otherRemotes.length === remotes.length) {
        return false
      }
      const enterpriseCandidates = new Set<string>()
      for (const { url } of otherRemotes) {
        const host = await githubCandidateHost(repoPath, url, localGitOptions)
        if (host === undefined) {
          return false
        }
        if (!host) {
          continue
        }
        if (isDefaultGitHubHost(host)) {
          return false
        }
        enterpriseCandidates.add(host)
      }
      return !(await hasPossibleGitHubEnterpriseHost(
        enterpriseCandidates,
        repoPath,
        localGitOptions
      ))
    }
    for (const { url } of remotes) {
      const identity = parseGitHubRemoteIdentity(url)
      if (
        !identity ||
        (!isDefaultGitHubHost(identity.host) &&
          !(await isGitHubHostAuthenticated(identity.host, repoPath, null, localGitOptions)))
      ) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}
