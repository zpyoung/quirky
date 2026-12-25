import type { PRCheckDetail } from '../../shared/github/check-types'
import type { PRComment } from '../../shared/github/comment-types'
import type { GitHubPRFile, GitHubPRFileContents } from '../../shared/github/pull-request-types'
import type { GitHubWorkItemDetails } from '../../shared/github/work-item-types'
import type { IssueSourcePreference } from '../../shared/repo-types'
import {
  getPRChecks,
  getPRComments,
  getWorkItemWithRepository,
  getWorkItemWithExactRepository
} from './client'
import { RateLimitBudgetError } from './client/lookup/pr-lookup-rate-limit'
import { acquire, release, type LocalGitExecOptions } from './gh-utils'
import { resolveGitHubRepoExecution, type GitHubApiRepository } from './github-api-repository'
import { isValidGitHubApiRepository } from './github-api-repository-validation'
import { getIssueBodyAndComments, getIssueDetailsViaGraphQL } from './issue-work-item-details'
import { getPRFiles, getPRMetadata, mergePRFileViewedStates } from './pull-request-file-data'
import { getPRDetailContext } from './pull-request-detail-context'
import { getPRFileContents as loadPRFileContents } from './pull-request-file-contents'
import {
  enrichItemDisplayAvatars,
  getMentionParticipants,
  getWorkItemParticipants
} from './work-item-participants'
import { withGhProjectAccount } from '../git/command-runner/gh-project-account-scope'

function localGitOptionArgs(options: LocalGitExecOptions = {}): [] | [LocalGitExecOptions] {
  return Object.keys(options).length > 0 ? [options] : []
}

async function withWorkItemDetailsPermit<T>(operation: () => Promise<T>): Promise<T> {
  await acquire()
  try {
    return await operation()
  } finally {
    release()
  }
}

async function getPRChecksForDetails(
  repoPath: string,
  prNumber: number,
  headSha: string | undefined,
  repository: GitHubApiRepository | null,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  userRefresh = false
): Promise<PRCheckDetail[]> {
  if (!repository) {
    return []
  }
  try {
    return await getPRChecks(
      repoPath,
      prNumber,
      headSha,
      repository,
      userRefresh ? { noCache: true } : undefined,
      connectionId,
      ...localGitOptionArgs(localGitOptions)
    )
  } catch (error) {
    console.warn('getWorkItemDetails PR checks failed:', error)
    return []
  }
}

async function getPRCommentsForDetails(
  ...args: Parameters<typeof getPRComments>
): Promise<PRComment[]> {
  try {
    return await getPRComments(...args)
  } catch (error) {
    // Why: a quota refusal lasts until reset, so callers keep their cached details instead of a blank list.
    if (error instanceof RateLimitBudgetError) {
      throw error
    }
    return []
  }
}

export async function getWorkItemDetails(
  repoPath: string,
  number: number,
  type?: 'issue' | 'pr',
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  preference?: IssueSourcePreference,
  repositoryOverride?: unknown,
  userRefresh = false
): Promise<GitHubWorkItemDetails | null> {
  return withGhProjectAccount(repoPath, localGitOptions.ghAccount, async () => {
    let issueRepositoryOverride: GitHubApiRepository | null = null
    if (type === 'issue' && repositoryOverride != null) {
      if (!isValidGitHubApiRepository(repositoryOverride)) {
        return null
      }
      issueRepositoryOverride = (
        await resolveGitHubRepoExecution(
          repoPath,
          repositoryOverride,
          connectionId,
          localGitOptions
        )
      ).ownerRepo
      if (!issueRepositoryOverride) {
        return null
      }
    }
    const {
      item,
      repository: selectedRepository,
      issueDetails
    } = issueRepositoryOverride
      ? await getWorkItemWithExactRepository(
          repoPath,
          issueRepositoryOverride,
          number,
          'issue',
          connectionId,
          localGitOptions,
          { includeIssueDetails: true }
        )
      : await getWorkItemWithRepository(
          repoPath,
          number,
          type,
          connectionId,
          localGitOptions,
          preference,
          type === 'issue'
        )
    if (!item) {
      return null
    }

    // Keep the conversation in the same repository as the selected issue.
    const resolvedRepository =
      item.type === 'issue'
        ? selectedRepository
        : (await resolveGitHubRepoExecution(repoPath, item.prRepo, connectionId, localGitOptions))
            .ownerRepo

    if (item.type === 'issue') {
      return withWorkItemDetailsPermit(async () => {
        const collapsed =
          issueDetails === undefined
            ? await getIssueDetailsViaGraphQL(
                repoPath,
                item.number,
                resolvedRepository,
                connectionId,
                localGitOptions
              )
            : issueDetails
        if (collapsed) {
          return {
            item: enrichItemDisplayAvatars(item, [
              ...collapsed.participants,
              ...collapsed.assigneeUsers
            ]),
            body: collapsed.body,
            ...(collapsed.attachmentImageUrls
              ? { attachmentImageUrls: collapsed.attachmentImageUrls }
              : {}),
            comments: collapsed.comments,
            assignees: collapsed.assignees,
            participants: collapsed.participants,
            timelineItems: collapsed.timelineItems
          }
        }
        const [{ body, attachmentImageUrls, comments, assignees, timelineItems }, participants] =
          await Promise.all([
            getIssueBodyAndComments(
              repoPath,
              item.number,
              resolvedRepository,
              connectionId,
              localGitOptions
            ),
            getWorkItemParticipants(
              repoPath,
              item,
              resolvedRepository,
              connectionId,
              localGitOptions
            )
          ])
        const mentionParticipants = await getMentionParticipants(
          repoPath,
          item,
          comments,
          participants,
          resolvedRepository,
          connectionId,
          localGitOptions
        )
        return {
          item: enrichItemDisplayAvatars(item, mentionParticipants),
          body,
          ...(attachmentImageUrls ? { attachmentImageUrls } : {}),
          comments,
          assignees,
          participants: mentionParticipants,
          timelineItems
        }
      })
    }

    // Nested client reads own their semaphore permits, so they stay outside these permits.
    const detailContext = withWorkItemDetailsPermit(() =>
      getPRDetailContext(repoPath, item.number, resolvedRepository, connectionId, localGitOptions)
    )
    const [{ viewedStates, participants }, metadata, files, comments] = await Promise.all([
      detailContext,
      detailContext.then(
        ({ metadata }) =>
          metadata ??
          withWorkItemDetailsPermit(() =>
            getPRMetadata(
              repoPath,
              item.number,
              resolvedRepository,
              connectionId,
              localGitOptions,
              userRefresh
            )
          )
      ),
      withWorkItemDetailsPermit(() =>
        getPRFiles(
          repoPath,
          item.number,
          resolvedRepository,
          connectionId,
          localGitOptions,
          userRefresh
        )
      ),
      resolvedRepository
        ? getPRCommentsForDetails(
            repoPath,
            item.number,
            { prRepo: resolvedRepository, ...(userRefresh ? { noCache: true } : {}) },
            connectionId,
            ...localGitOptionArgs(localGitOptions)
          )
        : Promise.resolve([])
    ])

    const [mentionParticipants, checks] = await Promise.all([
      withWorkItemDetailsPermit(() =>
        getMentionParticipants(
          repoPath,
          item,
          comments,
          participants,
          resolvedRepository,
          connectionId,
          localGitOptions
        )
      ),
      getPRChecksForDetails(
        repoPath,
        item.number,
        metadata.headSha,
        resolvedRepository,
        connectionId,
        localGitOptions,
        userRefresh
      )
    ])

    return {
      item: enrichItemDisplayAvatars(
        resolvedRepository ? { ...item, prRepo: resolvedRepository } : item,
        mentionParticipants
      ),
      body: metadata.body,
      ...(metadata.attachmentImageUrls
        ? { attachmentImageUrls: metadata.attachmentImageUrls }
        : {}),
      comments,
      headSha: metadata.headSha,
      baseSha: metadata.baseSha,
      pullRequestId: viewedStates?.pullRequestId,
      checks,
      files: files === null ? undefined : mergePRFileViewedStates(files, viewedStates),
      filesUnavailable: files === null,
      participants: mentionParticipants
    }
  })
}

export async function getPRFileContents(args: {
  repoPath: string
  connectionId?: string | null
  localGitOptions?: LocalGitExecOptions
  prRepo?: GitHubApiRepository | null
  prNumber: number
  path: string
  oldPath?: string
  status: GitHubPRFile['status']
  headSha: string
  baseSha: string
}): Promise<GitHubPRFileContents> {
  return loadPRFileContents(args)
}
