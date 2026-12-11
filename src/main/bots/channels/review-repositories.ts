import { createHash } from 'node:crypto'
import type { BotReviewRepository } from '../../../shared/bots/bot-review'
import { isRepoOnCatalogHost } from '../../../shared/execution-host'
import { projectGroupIdFromRepoId } from '../../../shared/folder-workspace-worktree'
import type { Repo } from '../../../shared/repo-types'
import { readRemoteUrl, withSharedRemoteUrlReads } from '../../git/remote-url-probe'
import { readGitHubAuthoredReviewPage } from '../../github/client/list/authored-review-observations'
import { ghRepoExecOptions, githubRepoContext } from '../../github/gh-utils'
import { getGitHubApiRepositoryForRemote } from '../../github/github-api-repository'
import { parseGitHubRemoteIdentity } from '../../github/github-remote-identity-parsing'
import { readGitLabAuthoredReviewPage } from '../../gitlab/authored-review-observations'
import {
  getGlabKnownHosts,
  getProjectRefForRemote,
  glabRepoExecOptions
} from '../../gitlab/gl-utils'
import { parseRemoteProjectRefCandidate } from '../../gitlab/project-ref-parser'
import type {
  AuthoredReviewCursor,
  AuthoredReviewPage
} from '../../source-control/authored-review-observation'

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

export async function readAuthoredReviews(
  repo: Repo,
  cursor: AuthoredReviewCursor | null,
  signal: AbortSignal
): Promise<AuthoredReviewPage | null> {
  const remote = repo.gitRemoteIdentity
  if (remote == null || botReviewRepository(repo) === null) {
    return null
  }
  const options = { admissionTier: 'background' as const, ghAccount: repo.ghAccount }
  const context = { repoPath: repo.path, admissionTier: options.admissionTier }
  const identity = await withSharedRemoteUrlReads(async () => {
    const url = await readRemoteUrl(context, remote.remoteName)
    if (url?.trim() !== remote.remoteUrl.trim()) {
      return null
    }
    const expectedGitLab = parseRemoteProjectRefCandidate(url)
    if (expectedGitLab !== null && expectedGitLab.host !== 'github.com') {
      const knownHosts = await getGlabKnownHosts(null, options)
      const project = await getProjectRefForRemote(
        repo.path,
        remote.remoteName,
        knownHosts,
        null,
        options
      )
      if (project?.host === expectedGitLab.host && project.path === expectedGitLab.path) {
        return { provider: 'gitlab' as const, project }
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
  if (identity === null) {
    return null
  }
  const position = cursor?.provider === identity.provider ? cursor.value : null
  return identity.provider === 'gitlab'
    ? readGitLabAuthoredReviewPage(
        identity.project,
        glabRepoExecOptions(repo.path, null, options),
        position,
        signal
      )
    : readGitHubAuthoredReviewPage(
        identity.project,
        ghRepoExecOptions(githubRepoContext(repo.path, null, options)),
        position,
        signal
      )
}
