import type { IssueSourcePreference } from '../../../../shared/repo-types'
import { acquire, release, classifyGhError, type LocalGitExecOptions } from '../../gh-utils'
import {
  resolveGitHubApiRepository,
  resolveGitHubApiRepositoryCandidates,
  resolveIssueGitHubApiRepositorySource,
  type GitHubApiRepository
} from '../../github-api-repository'
import { githubRepoIdentityKey } from '../../../../shared/github/repository-identity-key'
import type { MainWorkItem } from './../map/work-item-field-coercion'
import {
  getIssueDetailsViaGraphQL,
  type CollapsedIssueDetails
} from '../../issue-work-item-details'
import {
  fetchIssueWorkItem,
  fetchPullRequestWorkItem,
  fetchPullRequestWorkItemFromCandidates
} from './work-item-fetch'
export async function getWorkItem(
  repoPath: string,
  number: number,
  type?: 'issue' | 'pr',
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  preference?: IssueSourcePreference
): Promise<MainWorkItem | null> {
  const { item } = await getWorkItemWithRepository(
    repoPath,
    number,
    type,
    connectionId,
    localGitOptions,
    preference
  )
  return item
}

export type WorkItemRepositoryLookup = {
  item: MainWorkItem | null
  repository: GitHubApiRepository | null
  issueDetails?: CollapsedIssueDetails | null
}

export async function getWorkItemWithRepository(
  repoPath: string,
  number: number,
  type?: 'issue' | 'pr',
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  preference?: IssueSourcePreference,
  includeIssueDetails = false
): Promise<WorkItemRepositoryLookup> {
  await acquire()
  try {
    // Why: listWorkItems uses resolveIssueGitHubApiRepositorySource; open-by-number
    // must share that preference so origin/upstream toggles cannot disagree.
    if (type === 'issue') {
      const { source } = await resolveIssueGitHubApiRepositorySource(
        repoPath,
        preference,
        connectionId,
        localGitOptions
      )
      // Why: explicit origin with no origin identity must not bare-lookup ambient gh
      // (same fail-closed rule as origin-pinned PR candidate resolution).
      if (!source && preference === 'origin') {
        return { item: null, repository: null }
      }
      const issueDetails =
        includeIssueDetails && source
          ? await getIssueDetailsViaGraphQL(
              repoPath,
              number,
              source,
              connectionId,
              localGitOptions,
              true
            )
          : undefined
      return {
        item:
          issueDetails?.item ??
          (await fetchIssueWorkItem(repoPath, source, number, connectionId, localGitOptions)),
        repository: source,
        ...(includeIssueDetails ? { issueDetails } : {})
      }
    }
    if (type === 'pr') {
      return {
        item: await fetchPullRequestWorkItemFromCandidates(
          repoPath,
          number,
          connectionId,
          localGitOptions,
          preference
        ),
        repository: null
      }
    }

    try {
      const { source } = await resolveIssueGitHubApiRepositorySource(
        repoPath,
        preference,
        connectionId,
        localGitOptions
      )
      if (source || preference !== 'origin') {
        const issue = await fetchIssueWorkItem(
          repoPath,
          source,
          number,
          connectionId,
          localGitOptions
        )
        if (issue) {
          return { item: issue, repository: source }
        }
      }
    } catch (err) {
      // Why: only fall through to PR #N on a genuine 404; re-throw transient errors so a flake can't surface an unrelated PR.
      const stderr = err instanceof Error ? err.message : String(err)
      if (classifyGhError(stderr).type !== 'not_found') {
        throw err
      }
    }
    return {
      item: await fetchPullRequestWorkItemFromCandidates(
        repoPath,
        number,
        connectionId,
        localGitOptions,
        preference
      ),
      repository: null
    }
  } catch {
    return { item: null, repository: null }
  } finally {
    release()
  }
}

/** Reads one item from its configured repository, without probing other projects. */
export async function getWorkItemByOwnerRepo(
  repoPath: string,
  ownerRepo: GitHubApiRepository,
  number: number,
  type: 'issue' | 'pr',
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  signal?: AbortSignal
): Promise<MainWorkItem | null> {
  const { item } = await getWorkItemWithExactRepository(
    repoPath,
    ownerRepo,
    number,
    type,
    connectionId,
    localGitOptions,
    { signal }
  )
  return item
}

/** Reads an item from a configured remote's repository; issue reads can reuse the detail query. */
export async function getWorkItemWithExactRepository(
  repoPath: string,
  ownerRepo: GitHubApiRepository,
  number: number,
  type: 'issue' | 'pr',
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  options: { includeIssueDetails?: boolean; signal?: AbortSignal } = {}
): Promise<WorkItemRepositoryLookup> {
  options.signal?.throwIfAborted()
  const requestedHost = ownerRepo.host?.trim().toLowerCase()
  const requestedRepository = requestedHost
    ? { ...ownerRepo, host: requestedHost }
    : await resolveGitHubApiRepository(repoPath, ownerRepo, connectionId, localGitOptions)
  options.signal?.throwIfAborted()
  if (!requestedRepository) {
    return { item: null, repository: null }
  }
  const { candidates } = await resolveGitHubApiRepositoryCandidates(
    repoPath,
    connectionId,
    localGitOptions
  )
  options.signal?.throwIfAborted()
  const requestedKey = githubRepoIdentityKey(requestedRepository)
  const matchedRepository = candidates.find(
    (candidate) => githubRepoIdentityKey(candidate) === requestedKey
  )
  // Why: this lookup is reachable from pasted links. Restricting it to a
  // configured remote prevents gh from sending credentials to an arbitrary host.
  if (!matchedRepository) {
    return { item: null, repository: null }
  }
  await acquire(options.signal)
  try {
    if (type === 'issue') {
      const issueDetails = options.includeIssueDetails
        ? await getIssueDetailsViaGraphQL(
            repoPath,
            number,
            matchedRepository,
            connectionId,
            localGitOptions,
            true
          )
        : undefined
      return {
        item:
          issueDetails?.item ??
          (await fetchIssueWorkItem(
            repoPath,
            matchedRepository,
            number,
            connectionId,
            localGitOptions
          )),
        repository: matchedRepository,
        ...(options.includeIssueDetails ? { issueDetails } : {})
      }
    }
    return {
      item: await fetchPullRequestWorkItem(
        repoPath,
        matchedRepository,
        number,
        connectionId,
        localGitOptions,
        options.signal
      ),
      repository: matchedRepository
    }
  } catch {
    return { item: null, repository: null }
  } finally {
    release()
  }
}
