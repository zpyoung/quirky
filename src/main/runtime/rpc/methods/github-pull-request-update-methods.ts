import { defineMethod } from '../core'
import { gitHubRepoSelector } from './github-repo-selector-param'
import { announceGitHubMutation } from './github-work-item-mutation-announcement'
import {
  MarkPrReadyForReview,
  MergePr,
  PRReviewComment,
  PRReviewCommentReply,
  RemovePrReviewers,
  RequestPrReviewers,
  SetPrAutoMerge,
  UpdatePr,
  UpdatePrState,
  UpdatePrTitle
} from '../../../../shared/rpc-contract/github-pull-request-update-params'

export const GITHUB_PULL_REQUEST_UPDATE_METHODS = [
  defineMethod({
    name: 'github.updatePRTitle',
    permission: 'workspace',
    params: UpdatePrTitle,
    handler: async (params, context) => {
      const { runtime } = context
      const repo = gitHubRepoSelector(params)
      return announceGitHubMutation(
        context,
        repo,
        { type: 'pr', number: params.prNumber },
        await runtime.updateRepoPRTitle(repo, params.prNumber, params.title, params.prRepo ?? null)
      )
    }
  }),
  defineMethod({
    name: 'github.updatePR',
    permission: 'workspace',
    params: UpdatePr,
    handler: async (params, { runtime }) =>
      runtime.updateRepoPRDetails(
        gitHubRepoSelector(params),
        params.prNumber,
        params.updates,
        params.prRepo ?? null
      )
  }),
  defineMethod({
    name: 'github.mergePR',
    permission: 'workspace',
    params: MergePr,
    handler: async (params, context) => {
      const { runtime } = context
      const repo = gitHubRepoSelector(params)
      return announceGitHubMutation(
        context,
        repo,
        { type: 'pr', number: params.prNumber },
        await runtime.mergeRepoPR(
          repo,
          params.prNumber,
          params.method,
          params.prRepo ?? null,
          params.expectedHeadSha
        )
      )
    }
  }),
  defineMethod({
    name: 'github.setPRAutoMerge',
    permission: 'workspace',
    params: SetPrAutoMerge,
    handler: async (params, context) => {
      const { runtime } = context
      const repo = gitHubRepoSelector(params)
      return announceGitHubMutation(
        context,
        repo,
        { type: 'pr', number: params.prNumber },
        await runtime.setRepoPRAutoMerge(
          repo,
          params.prNumber,
          params.enabled,
          params.method,
          params.prRepo ?? null,
          params.expectedHeadSha
        )
      )
    }
  }),
  defineMethod({
    name: 'github.updatePRState',
    permission: 'workspace',
    params: UpdatePrState,
    handler: async (params, context) => {
      const { runtime } = context
      const repo = gitHubRepoSelector(params)
      return announceGitHubMutation(
        context,
        repo,
        { type: 'pr', number: params.prNumber },
        await runtime.updateRepoPRState(
          repo,
          params.prNumber,
          params.updates,
          params.prRepo ?? null
        )
      )
    }
  }),
  defineMethod({
    name: 'github.markPRReadyForReview',
    permission: 'workspace',
    params: MarkPrReadyForReview,
    handler: async (params, context) => {
      const { runtime } = context
      const repo = gitHubRepoSelector(params)
      return announceGitHubMutation(
        context,
        repo,
        { type: 'pr', number: params.prNumber },
        await runtime.markRepoPRReadyForReview(
          repo,
          params.prNumber,
          params.prRepo ?? null,
          ...(params.draft === true ? ([true] as const) : [])
        )
      )
    }
  }),
  defineMethod({
    name: 'github.requestPRReviewers',
    permission: 'workspace',
    params: RequestPrReviewers,
    handler: async (params, context) => {
      const { runtime } = context
      const repo = gitHubRepoSelector(params)
      return announceGitHubMutation(
        context,
        repo,
        { type: 'pr', number: params.prNumber },
        await runtime.requestRepoPRReviewers(
          repo,
          params.prNumber,
          params.reviewers,
          params.prRepo ?? null
        )
      )
    }
  }),
  defineMethod({
    name: 'github.removePRReviewers',
    permission: 'workspace',
    params: RemovePrReviewers,
    handler: async (params, context) => {
      const { runtime } = context
      const repo = gitHubRepoSelector(params)
      return announceGitHubMutation(
        context,
        repo,
        { type: 'pr', number: params.prNumber },
        await runtime.removeRepoPRReviewers(
          repo,
          params.prNumber,
          params.reviewers,
          params.prRepo ?? null
        )
      )
    }
  }),
  defineMethod({
    name: 'github.addPRReviewComment',
    permission: 'workspace',
    params: PRReviewComment,
    handler: async (params, context) => {
      const { runtime } = context
      const repo = gitHubRepoSelector(params)
      return announceGitHubMutation(
        context,
        repo,
        { type: 'pr', number: params.prNumber },
        await runtime.addRepoPRReviewComment(repo, {
          prNumber: params.prNumber,
          prRepo: params.prRepo ?? null,
          commitId: params.commitId,
          path: params.path,
          line: params.line,
          startLine: params.startLine,
          body: params.body
        })
      )
    }
  }),
  defineMethod({
    name: 'github.addPRReviewCommentReply',
    permission: 'workspace',
    params: PRReviewCommentReply,
    handler: async (params, context) => {
      const { runtime } = context
      const repo = gitHubRepoSelector(params)
      return announceGitHubMutation(
        context,
        repo,
        { type: 'pr', number: params.prNumber },
        await runtime.addRepoPRReviewCommentReply(repo, {
          prNumber: params.prNumber,
          commentId: params.commentId,
          body: params.body,
          threadId: params.threadId,
          path: params.path,
          line: params.line,
          prRepo: params.prRepo ?? null
        })
      )
    }
  })
]
