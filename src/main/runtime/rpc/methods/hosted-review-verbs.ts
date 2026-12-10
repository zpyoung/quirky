import { defineMethod } from '../core'
import {
  HostedReviewChecks,
  HostedReviewFailures,
  HostedReviewMerge,
  HostedReviewMergePinned,
  HostedReviewShow
} from '../../../../shared/rpc-contract/hosted-review-verb-params'
import {
  mergeReview,
  readFailures,
  readReview,
  readReviewChecks,
  requireHostedReviewVerbStore
} from '../../../avatar/hosted-review-verbs'

export const HOSTED_REVIEW_VERB_METHODS = [
  defineMethod({
    name: 'hostedReview.show',
    permission: 'workspace',
    params: HostedReviewShow,
    handler: async (params, { runtime }) =>
      readReview(runtime, requireHostedReviewVerbStore(runtime), params.worktree)
  }),
  defineMethod({
    name: 'hostedReview.checks',
    permission: 'workspace',
    params: HostedReviewChecks,
    handler: async (params, { runtime }) =>
      readReviewChecks(runtime, requireHostedReviewVerbStore(runtime), params.worktree)
  }),
  defineMethod({
    name: 'hostedReview.failures',
    permission: 'workspace',
    params: HostedReviewFailures,
    handler: async (params, { runtime }) =>
      readFailures(runtime, requireHostedReviewVerbStore(runtime), params.worktree, params.maxLines)
  }),
  defineMethod({
    name: 'hostedReview.merge',
    permission: 'workspace',
    params: HostedReviewMerge,
    handler: async (params, { runtime }) =>
      mergeReview(runtime, requireHostedReviewVerbStore(runtime), {
        worktree: params.worktree,
        ...(params.method ? { method: params.method } : {}),
        ...(params.confirm === true ? { confirm: true } : {})
      })
  }),
  defineMethod({
    name: 'hostedReview.mergePinned',
    permission: 'workspace',
    params: HostedReviewMergePinned,
    handler: async ({ worktree, method, expected }, { runtime }) =>
      mergeReview(runtime, requireHostedReviewVerbStore(runtime), {
        worktree,
        ...(method === undefined ? {} : { method }),
        expected,
        confirm: true
      })
  })
]
