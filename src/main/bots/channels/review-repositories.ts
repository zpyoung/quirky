import { createHash } from 'node:crypto'
import {
  isSameBotReviewSelection,
  type BotReviewIdentity,
  type BotReviewRepository,
  type BotReviewSelection
} from '../../../shared/bots/bot-review'
import { isRepoOnCatalogHost } from '../../../shared/execution-host'
import { projectGroupIdFromRepoId } from '../../../shared/folder-workspace-worktree'
import type { Repo } from '../../../shared/repo-types'
import { readRemoteUrl, withSharedRemoteUrlReads } from '../../git/remote-url-probe'
import type { GitAdmissionTier } from '../../git/command-runner/git-exec-options'
import {
  identifyGitHubReviewSource,
  readGitHubAuthoredReviewPage
} from '../../github/client/list/authored-review-observations'
import { ghRepoExecOptions, githubRepoContext } from '../../github/gh-utils'
import { getGitHubApiRepositoryForRemote } from '../../github/github-api-repository'
import { parseGitHubRemoteIdentity } from '../../github/github-remote-identity-parsing'
import {
  identifyGitLabReviewSource,
  readGitLabAuthoredReviewPage
} from '../../gitlab/authored-review-observations'
import { getGlabKnownHosts, glabRepoExecOptions } from '../../gitlab/gl-utils'
import { parseRemoteProjectRefCandidate } from '../../gitlab/project-ref-parser'
import type { AuthoredReviewPage } from '../../source-control/authored-review-observation'

export function botReviewRepository(repo: Repo): BotReviewRepository | null {
  const remote = repo.gitRemoteIdentity
  if (
    repo.kind === 'folder' ||
    projectGroupIdFromRepoId(repo.id) !== null ||
    repo.hiddenAt != null ||
    !isRepoOnCatalogHost(repo) ||
    remote == null ||
    !/^[a-z0-9_][a-z0-9_./-]*$/i.test(remote.remoteName)
  ) {
    return null
  }
  const ref = parseRemoteProjectRefCandidate(remote.remoteUrl)
  if (
    ref === null ||
    !/^[a-z0-9][a-z0-9.-]*(?::\d+)?$/i.test(ref.host) ||
    !/^[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)+$/i.test(ref.path) ||
    ref.path.split('/').some((part) => part === '.' || part === '..')
  ) {
    return null
  }
  const remoteRevision = createHash('sha256')
    .update(
      JSON.stringify([
        repo.path,
        remote.remoteName,
        remote.remoteUrl.trim(),
        repo.ghAccount?.host,
        repo.ghAccount?.user
      ])
    )
    .digest('hex')
  return {
    repoId: repo.id,
    remoteRevision,
    label: repo.displayName,
    remote: `${ref.host}/${ref.path}`
  }
}

export function currentBotReviewRepository(
  repos: readonly Repo[],
  selection: BotReviewSelection
): Repo | undefined {
  const repo = repos.find(({ id }) => id === selection.repoId)
  return repo && isSameBotReviewSelection(botReviewRepository(repo), selection) ? repo : undefined
}

async function resolveReviewRoute(
  repo: Repo,
  admissionTier: GitAdmissionTier,
  signal: AbortSignal
) {
  const remote = repo.gitRemoteIdentity
  if (remote == null || botReviewRepository(repo) === null) {
    return null
  }
  const options = { admissionTier, ghAccount: repo.ghAccount }
  const context = { repoPath: repo.path, admissionTier }
  const route = await withSharedRemoteUrlReads(async () => {
    const url = await readRemoteUrl(context, remote.remoteName)
    signal.throwIfAborted()
    if (url?.trim() !== remote.remoteUrl.trim()) {
      return null
    }
    const expectedGitLab = parseRemoteProjectRefCandidate(url)
    if (expectedGitLab !== null && expectedGitLab.host !== 'github.com') {
      const knownHosts = await getGlabKnownHosts(null, options)
      signal.throwIfAborted()
      // Background reads cannot probe unconfigured hosts with the user's glab environment.
      if (knownHosts.includes(expectedGitLab.host)) {
        return { provider: 'gitlab' as const, project: expectedGitLab }
      }
    }
    const expectedGitHub = parseGitHubRemoteIdentity(url)
    if (expectedGitHub !== null) {
      const project = await getGitHubApiRepositoryForRemote(
        repo.path,
        remote.remoteName,
        null,
        options,
        {
          requireVerifiedSshProbe: true
        }
      )
      if (
        project?.host === expectedGitHub.host &&
        project.owner.toLowerCase() === expectedGitHub.owner.toLowerCase() &&
        project.repo.toLowerCase() === expectedGitHub.repo.toLowerCase()
      ) {
        return { provider: 'github' as const, project: expectedGitHub }
      }
    }
    return null
  })
  signal.throwIfAborted()
  if (route === null) {
    return null
  }
  return route.provider === 'gitlab'
    ? { ...route, exec: glabRepoExecOptions(repo.path, null, options) }
    : { ...route, exec: ghRepoExecOptions(githubRepoContext(repo.path, null, options)) }
}

export async function identifyBotReviewSource(
  repo: Repo,
  signal: AbortSignal
): Promise<BotReviewIdentity | null> {
  const route = await resolveReviewRoute(repo, 'interactive', signal)
  if (route === null) {
    return null
  }
  return route.provider === 'gitlab'
    ? identifyGitLabReviewSource(route.project, route.exec, signal)
    : identifyGitHubReviewSource(route.project, route.exec, signal)
}

export async function readAuthoredReviews(
  repo: Repo,
  expected: BotReviewIdentity,
  cursor: string | null,
  signal: AbortSignal
): Promise<AuthoredReviewPage | null> {
  const route = await resolveReviewRoute(repo, 'background', signal)
  if (route?.provider !== expected.provider || route.project.host !== expected.host) {
    return null
  }
  return route.provider === 'gitlab'
    ? readGitLabAuthoredReviewPage(route.project, route.exec, expected, cursor, signal)
    : readGitHubAuthoredReviewPage(route.project, route.exec, expected, cursor, signal)
}
