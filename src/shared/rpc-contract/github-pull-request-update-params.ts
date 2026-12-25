import { z } from 'zod'
import { GitHubRepoSelector, SlugRepo } from './github-repo-target-params'
import { FullGitObjectId } from './git-object-id-params'
import { OptionalString, requiredString } from './rpc-param-primitives'

export const UpdatePrTitle = GitHubRepoSelector.extend({
  prNumber: z.number().int().positive(),
  title: requiredString('Missing title'),
  prRepo: SlugRepo.nullable().optional()
})

export const UpdatePr = GitHubRepoSelector.extend({
  prNumber: z.number().int().positive(),
  updates: z.object({
    title: OptionalString,
    body: z.string().optional()
  }),
  prRepo: SlugRepo.nullable().optional()
})

/** `expectedHeadSha`: the PR head the client reviewed; older hosts drop it and merge unfenced. */
export const MergePr = GitHubRepoSelector.extend({
  prNumber: z.number().int().positive(),
  method: z.enum(['merge', 'squash', 'rebase']).optional(),
  prRepo: SlugRepo.nullable().optional(),
  expectedHeadSha: FullGitObjectId.transform((sha) => sha.toLowerCase())
    .nullable()
    .optional()
})

export const SetPrAutoMerge = GitHubRepoSelector.extend({
  prNumber: z.number().int().positive(),
  enabled: z.boolean(),
  method: z.enum(['merge', 'squash', 'rebase']).optional(),
  prRepo: SlugRepo.nullable().optional(),
  expectedHeadSha: FullGitObjectId.transform((sha) => sha.toLowerCase())
    .nullable()
    .optional()
})

export const UpdatePrState = GitHubRepoSelector.extend({
  prNumber: z.number().int().positive(),
  prRepo: SlugRepo.nullable().optional(),
  updates: z.object({
    state: z.enum(['open', 'closed'])
  })
})

export const MarkPrReadyForReview = GitHubRepoSelector.extend({
  prNumber: z.number().int().positive(),
  prRepo: SlugRepo.nullable().optional(),
  draft: z.boolean().optional()
})

export const RequestPrReviewers = GitHubRepoSelector.extend({
  prNumber: z.number().int().positive(),
  prRepo: SlugRepo.nullable().optional(),
  reviewers: z.array(z.string()).min(1)
})

export const RemovePrReviewers = GitHubRepoSelector.extend({
  prNumber: z.number().int().positive(),
  prRepo: SlugRepo.nullable().optional(),
  reviewers: z.array(z.string()).min(1)
})

export const PRReviewComment = GitHubRepoSelector.extend({
  prNumber: z.number().int().positive(),
  prRepo: SlugRepo.nullable().optional(),
  commitId: requiredString('Missing PR head SHA'),
  path: requiredString('File path required'),
  line: z.number().int().positive(),
  startLine: z.number().int().positive().optional(),
  body: requiredString('Comment body required')
})

export const PRReviewCommentReply = GitHubRepoSelector.extend({
  prNumber: z.number().int().positive(),
  commentId: z.number().int().positive(),
  body: requiredString('Comment body required'),
  threadId: OptionalString,
  path: OptionalString,
  line: z.number().int().positive().optional(),
  prRepo: SlugRepo.nullable().optional()
})
