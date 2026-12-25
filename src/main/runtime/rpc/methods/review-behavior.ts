// `git.reviewBehavior` and `git.reviewSource`: how code behaves differently between the two versions
// a branch or a hosted review compares. Read-only, on the host that holds the repository.

import {
  GIT_REVIEW_BEHAVIOR_METHOD,
  GIT_REVIEW_SOURCE_METHOD,
  GitReviewBehaviorParams,
  GitReviewSourceParams
} from '../../../../shared/rpc-contract/review-behavior-params'
import { readReviewBehavior, readReviewSource } from '../../../behavior-review/review-behavior'
import { defineMethod } from '../core'
import { reviewBehaviorHost } from './review-behavior-host'

export const REVIEW_BEHAVIOR_METHODS = [
  defineMethod({
    name: GIT_REVIEW_BEHAVIOR_METHOD,
    permission: 'workspace',
    params: GitReviewBehaviorParams,
    handler: (params, ctx) => readReviewBehavior(params, reviewBehaviorHost(ctx))
  }),
  defineMethod({
    name: GIT_REVIEW_SOURCE_METHOD,
    permission: 'workspace',
    params: GitReviewSourceParams,
    handler: (params, ctx) => readReviewSource(params, reviewBehaviorHost(ctx))
  })
]
