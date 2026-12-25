import { z } from 'zod'
import { salvagedOptional, salvagingArray } from '../../../src/shared/zod-salvage'
import type { GitHubReaction, PRComment } from '../../../src/shared/github/comment-types'
import type {
  GitHubAssignableUser,
  GitHubPRMergeMethodSettings,
  GitHubPRReviewSummary,
  GitHubRepositoryIdentity,
  ProviderCheckSummary
} from '../../../src/shared/github/pull-request-types'
import type { PRCheckDetail } from '../../../src/shared/github/check-types'
import type { ReviewMergeDependency } from '../../../src/shared/review-merge-dependency'
import {
  salvagedFiniteNumber,
  salvagedFlag,
  salvagedText
} from '../transport/salvaged-reply-fields'

// The entities the `github.*` PR reads are built out of: users, review summaries, repo identities,
// merge settings, check summaries, conversation comments and check rows. Checked against
// src/shared/github/pull-request-types.ts, comment-types.ts and check-types.ts, which
// src/main/runtime/rpc/methods/github-pull-request-methods.ts returns from the GitHub client
// verbatim.
//
// One rule runs through the file: a member the entity is *identified* by is required, and an entity
// missing one drops out of its list rather than failing the whole reply — which is what main's
// `return null` inside a `flatMap` did. Everything else is a salvaged optional with main's own
// default applied in the transform, because the shared types declare those members non-optional and
// every renderer reads them unguarded.

export const PR_STATE = ['open', 'closed', 'merged', 'draft'] as const
export const CHECK_STATUS = ['pending', 'success', 'failure', 'neutral'] as const
export const MERGEABLE_STATE = ['MERGEABLE', 'CONFLICTING', 'UNKNOWN'] as const
export const REVIEW_DECISION = ['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'] as const
const CHECK_RUN_STATUS = ['queued', 'in_progress', 'completed'] as const
// `action_required` stays in the set: dropping it rendered a merge-blocking approval gate as a
// pending check, because the shared classifier counts it as a failure.
const CHECK_RUN_CONCLUSION = [
  'success',
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'neutral',
  'skipped',
  'pending'
] as const
const MERGE_METHOD = ['merge', 'squash', 'rebase'] as const
const CHECK_SUMMARY_STATE = ['success', 'failure', 'pending', 'neutral', 'none'] as const
const REACTION_CONTENT = [
  '+1',
  '-1',
  'laugh',
  'confused',
  'heart',
  'hooray',
  'rocket',
  'eyes'
] as const

export function prAttachmentImageUrls(name: string) {
  return salvagedOptional(name, z.record(z.string().length(36), z.string().max(4096)))
}

/** `login` identifies the user; a row without one was never rendered. */
const assignableUserSchema = z
  .looseObject({
    login: z.string(),
    name: salvagedText('name'),
    avatarUrl: salvagedText('avatarUrl')
  })
  .transform((user): GitHubAssignableUser => ({
    login: user.login,
    name: user.name ?? null,
    avatarUrl: user.avatarUrl ?? ''
  }))

export function prUserList(name: string) {
  return salvagedOptional(name, salvagingArray(assignableUserSchema))
}

export const assignableUsersSchema = salvagingArray(assignableUserSchema)

/**
 * One review.
 *
 * Desktop maps `latestReviews` to a top-level `login`; raw `gh pr view --json` keeps a nested
 * `author.login`. Both are accepted so mobile never drops a reviewer, which is why `login` is
 * assembled in the transform rather than declared required at the top level.
 */
const reviewSummarySchema = z
  .looseObject({
    login: salvagedText('login'),
    state: salvagedText('state'),
    avatarUrl: salvagedText('avatarUrl'),
    author: salvagedOptional(
      'author',
      z.looseObject({
        login: salvagedText('login'),
        avatarUrl: salvagedText('avatarUrl'),
        avatar_url: salvagedText('avatar_url')
      })
    )
  })
  .transform((review, ctx): GitHubPRReviewSummary => {
    const login = review.login ?? review.author?.login
    if (login === undefined) {
      ctx.addIssue({ code: 'custom', message: 'review has no login', input: review })
      return z.NEVER
    }
    return {
      login,
      state: review.state ?? null,
      avatarUrl: review.avatarUrl ?? review.author?.avatarUrl ?? review.author?.avatar_url ?? null
    }
  })

export function prReviewList(name: string) {
  return salvagedOptional(name, salvagingArray(reviewSummarySchema))
}

/**
 * The head repo a fork PR's checks and merge are keyed on.
 *
 * Empty owner or repo is malformed rather than a valid identity, so `.min(1)` keeps main's falsy
 * drop. `host` is carried because dropping it strips the GitHub Enterprise identity before every
 * subsequent PR RPC, forcing the host to re-derive it per call.
 */
const repoIdentitySchema = z
  .looseObject({ owner: z.string().min(1), repo: z.string().min(1), host: salvagedText('host') })
  .transform((identity): GitHubRepositoryIdentity => ({
    owner: identity.owner,
    repo: identity.repo,
    ...(identity.host ? { host: identity.host } : {})
  }))

export function prRepoIdentity(name: string) {
  return salvagedOptional(name, repoIdentitySchema)
}

/** `defaultMethod` decides which methods the merge picker may offer, so a settings block without a
 *  readable one is no settings block at all. */
const mergeMethodSettingsSchema = z
  .looseObject({
    defaultMethod: z.enum(MERGE_METHOD),
    allowedMethods: z.looseObject({
      merge: salvagedFlag('merge'),
      squash: salvagedFlag('squash'),
      rebase: salvagedFlag('rebase')
    })
  })
  .transform((settings): GitHubPRMergeMethodSettings => ({
    defaultMethod: settings.defaultMethod,
    allowedMethods: {
      merge: settings.allowedMethods.merge ?? false,
      squash: settings.allowedMethods.squash ?? false,
      rebase: settings.allowedMethods.rebase ?? false
    }
  }))

export function prMergeMethodSettings(name: string) {
  return salvagedOptional(name, mergeMethodSettingsSchema)
}

const mergeDependencySchema: z.ZodType<ReviewMergeDependency> = z.object({
  number: z.number().int().positive(),
  headRefName: z.string().min(1)
})

/** The merge gate needs both members, so a partial dependency reads as an older host's silence. */
export function reviewMergeDependency(name: string) {
  return salvagedOptional(name, mergeDependencySchema)
}

/** `state` is the summary; the counts are all defaulted, so a block without a state is dropped. */
const checkSummarySchema = z
  .looseObject({
    state: z.enum(CHECK_SUMMARY_STATE),
    total: salvagedFiniteNumber('total'),
    passed: salvagedFiniteNumber('passed'),
    failed: salvagedFiniteNumber('failed'),
    pending: salvagedFiniteNumber('pending'),
    neutral: salvagedFiniteNumber('neutral'),
    cancelled: salvagedOptional('cancelled', z.number().int().nonnegative()),
    actionRequired: salvagedOptional('actionRequired', z.number().int().nonnegative()),
    scope: z.literal('pipeline').optional()
  })
  .transform((summary): ProviderCheckSummary => ({
    state: summary.state,
    total: summary.total ?? 0,
    passed: summary.passed ?? 0,
    failed: summary.failed ?? 0,
    pending: summary.pending ?? 0,
    neutral: summary.neutral ?? 0,
    ...(summary.cancelled !== undefined &&
    [summary.total, summary.passed, summary.failed, summary.pending, summary.neutral].every(
      (count) => count !== undefined
    )
      ? { cancelled: summary.cancelled }
      : {}),
    ...(summary.actionRequired !== undefined ? { actionRequired: summary.actionRequired } : {}),
    ...(summary.scope ? { scope: summary.scope } : {})
  }))

export function prCheckSummary(name: string) {
  return salvagedOptional(name, checkSummarySchema)
}

const reactionSchema = z
  .looseObject({ content: z.enum(REACTION_CONTENT), count: z.number().finite() })
  .transform((reaction): GitHubReaction => ({ content: reaction.content, count: reaction.count }))

/** One conversation comment. `id` is the identity the timeline keys and threads by. */
const prCommentSchema = z
  .looseObject({
    id: z.number().finite(),
    author: salvagedText('author'),
    authorAvatarUrl: salvagedText('authorAvatarUrl'),
    body: salvagedText('body'),
    attachmentImageUrls: prAttachmentImageUrls('attachmentImageUrls'),
    createdAt: salvagedText('createdAt'),
    url: salvagedText('url'),
    reactions: salvagedOptional('reactions', salvagingArray(reactionSchema)),
    path: salvagedText('path'),
    threadId: salvagedText('threadId'),
    isResolved: salvagedFlag('isResolved'),
    isOutdated: salvagedFlag('isOutdated'),
    side: salvagedOptional('side', z.enum(['LEFT', 'RIGHT'])),
    line: salvagedFiniteNumber('line'),
    startLine: salvagedFiniteNumber('startLine'),
    isBot: salvagedFlag('isBot'),
    anchor: salvagedOptional(
      'anchor',
      z.object({
        commit: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i),
        side: z.enum(['LEFT', 'RIGHT']),
        startLine: z.number().int().positive(),
        line: z.number().int().positive(),
        rows: z
          .array(
            z.object({
              before: z.number().int().nonnegative().nullable(),
              after: z.number().int().nonnegative().nullable(),
              text: z.string().max(512),
              kind: z.enum(['removed', 'added', 'context'])
            })
          )
          .max(160)
      })
    )
  })
  .transform((comment): PRComment => ({
    id: comment.id,
    author: comment.author ?? '',
    authorAvatarUrl: comment.authorAvatarUrl ?? '',
    body: comment.body ?? '',
    ...(comment.attachmentImageUrls ? { attachmentImageUrls: comment.attachmentImageUrls } : {}),
    createdAt: comment.createdAt ?? '',
    url: comment.url ?? '',
    // An empty reaction list reads as absent, so the timeline renders no reaction row at all.
    reactions: comment.reactions?.length ? comment.reactions : undefined,
    path: comment.path,
    threadId: comment.threadId,
    isResolved: comment.isResolved,
    isOutdated: comment.isOutdated,
    line: comment.line,
    startLine: comment.startLine,
    ...(comment.side ? { side: comment.side } : {}),
    ...(comment.anchor ? { anchor: comment.anchor } : {}),
    isBot: comment.isBot
  }))

/** Preserves upstream order — the timeline relies on it for thread grouping. */
export function prCommentList(name: string) {
  return salvagedOptional(name, salvagingArray(prCommentSchema))
}

/** One check row. `name` labels it and `status` decides its icon, so neither can be defaulted. */
const checkDetailSchema = z
  .looseObject({
    name: z.string(),
    status: z.enum(CHECK_RUN_STATUS),
    conclusion: salvagedOptional('conclusion', z.enum(CHECK_RUN_CONCLUSION)),
    url: salvagedText('url'),
    checkRunId: salvagedFiniteNumber('checkRunId'),
    workflowRunId: salvagedFiniteNumber('workflowRunId')
  })
  .transform((check): PRCheckDetail => ({
    name: check.name,
    status: check.status,
    conclusion: check.conclusion ?? null,
    url: check.url ?? null,
    checkRunId: check.checkRunId,
    workflowRunId: check.workflowRunId
  }))

export const prChecksSchema = salvagingArray(checkDetailSchema)

export function prCheckList(name: string) {
  return salvagedOptional(name, prChecksSchema)
}
