import { defineMethod } from '../core'
import { gitHubRepoSelector } from './github-repo-selector-param'
import { announceGitHubMutation } from './github-work-item-mutation-announcement'
import {
  PRCommentReaction,
  PrForBranch,
  PullRequest,
  PullRequestCheckDetails,
  PullRequestChecks,
  PullRequestFileContents,
  PullRequestFileViewed,
  RerunPullRequestChecks,
  ReviewThread
} from '../../../../shared/rpc-contract/github-pull-request-params'

export const GITHUB_PULL_REQUEST_METHODS = [
  defineMethod({
    name: 'github.prForBranch',
    permission: 'workspace',
    params: PrForBranch,
    handler: async (params, { runtime }) =>
      runtime.getRepoPRForBranch(
        gitHubRepoSelector(params),
        params.branch,
        params.linkedPRNumber,
        params.fallbackPRNumber,
        params.acceptMergedFallbackPR,
        params.currentHeadOid,
        params.reason,
        params.linkedPRUrl
      )
  }),
  defineMethod({
    name: 'github.prChecks',
    permission: 'workspace',
    params: PullRequestChecks,
    handler: async (params, { runtime }) =>
      runtime.getRepoPRChecks(
        gitHubRepoSelector(params),
        params.prNumber,
        params.headSha,
        params.prRepo ?? null,
        {
          noCache: params.noCache
        }
      )
  }),
  defineMethod({
    name: 'github.prCheckDetails',
    permission: 'workspace',
    params: PullRequestCheckDetails,
    handler: async (params, { runtime, signal }) =>
      runtime.getRepoPRCheckDetails(
        gitHubRepoSelector(params),
        {
          checkRunId: params.checkRunId,
          workflowRunId: params.workflowRunId,
          checkName: params.checkName,
          url: params.url,
          prRepo: params.prRepo ?? null
        },
        signal
      )
  }),
  defineMethod({
    name: 'github.rerunPRChecks',
    permission: 'workspace',
    params: RerunPullRequestChecks,
    handler: async (params, { runtime }) =>
      runtime.rerunRepoPRChecks(gitHubRepoSelector(params), params.prNumber, {
        headSha: params.headSha,
        failedOnly: params.failedOnly,
        prRepo: params.prRepo ?? null
      })
  }),
  defineMethod({
    name: 'github.prComments',
    permission: 'workspace',
    params: PullRequest,
    handler: async (params, { runtime }) =>
      runtime.getRepoPRComments(
        gitHubRepoSelector(params),
        params.prNumber,
        params.prRepo ?? null,
        {
          noCache: params.noCache
        }
      )
  }),
  defineMethod({
    name: 'github.setPRCommentReaction',
    permission: 'workspace',
    params: PRCommentReaction,
    handler: async (params, { runtime }) =>
      runtime.setRepoPRCommentReaction(
        gitHubRepoSelector(params),
        params.reactionSubjectId,
        params.content,
        params.reacted,
        params.prRepo ?? null
      )
  }),
  defineMethod({
    name: 'github.prFileContents',
    permission: 'workspace',
    params: PullRequestFileContents,
    handler: async (params, { runtime }) =>
      runtime.getRepoPRFileContents(gitHubRepoSelector(params), {
        prNumber: params.prNumber,
        prRepo: params.prRepo ?? null,
        path: params.path,
        oldPath: params.oldPath,
        status: params.status,
        headSha: params.headSha,
        baseSha: params.baseSha
      })
  }),
  defineMethod({
    name: 'github.resolveReviewThread',
    permission: 'workspace',
    params: ReviewThread,
    handler: async (params, { runtime }) =>
      runtime.resolveRepoReviewThread(
        gitHubRepoSelector(params),
        params.threadId,
        params.resolve,
        params.prRepo ?? null
      )
  }),
  defineMethod({
    name: 'github.setPRFileViewed',
    permission: 'workspace',
    params: PullRequestFileViewed,
    handler: async (params, context) => {
      const repo = gitHubRepoSelector(params)
      const viewed = await context.runtime.setRepoPRFileViewed(repo, {
        prRepo: params.prRepo ?? null,
        pullRequestId: params.pullRequestId,
        path: params.path,
        viewed: params.viewed
      })
      return params.prNumber === undefined
        ? viewed
        : announceGitHubMutation(context, repo, { type: 'pr', number: params.prNumber }, viewed)
    }
  })
]
