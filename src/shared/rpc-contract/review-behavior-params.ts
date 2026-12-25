// `git.reviewBehavior` and `git.reviewSource`, gated by `git.review-behavior.v1`: how the code
// behaves differently between the two versions a branch, a pull request or a merge request compares,
// and the source of either version. Neither checks out, fetches or changes anything.

import { z } from 'zod'
import { BehaviorReviewStateSchema } from '../behavior-review/behavior-review'
import { sourceRelativePath } from '../plugins/source-snapshots'
import { FullGitObjectId } from './git-object-id-params'

export const GIT_REVIEW_BEHAVIOR_METHOD = 'git.reviewBehavior'
export const GIT_REVIEW_SOURCE_METHOD = 'git.reviewSource'

const ObjectId = FullGitObjectId.toLowerCase()
const Id = z.string().min(1).max(4096)
/** Goes to Git on a line of its own: no line break, no option, and no search through history. */
const RefName = z
  .string()
  .max(1024)
  .regex(/^(?!-|.*(?::|\^\{\/))[^\s\p{Cc}]+$/u, 'Invalid ref name')

const ReviewComparison = z.discriminatedUnion('mode', [
  /** What `head` changed since it left `base`, as every hosted review shows it. */
  z.strictObject({ mode: z.literal('merge-base'), base: ObjectId, head: ObjectId }),
  /** Exactly these two commits. A first commit has no `base`. */
  z.strictObject({ mode: z.literal('direct'), base: ObjectId.nullable(), head: ObjectId }),
  /** Two tree objects that the host captured. */
  z.strictObject({ mode: z.literal('snapshots'), before: ObjectId, after: ObjectId }),
  /** A diff without two versions, for which the host says what is missing. */
  z.strictObject({ mode: z.literal('unpinned') })
])
export type ReviewComparison = z.infer<typeof ReviewComparison>

const REVIEW_PROVIDERS = ['git', 'github', 'gitlab'] as const

const ReviewedVersions = z.strictObject({
  /** Where the versions are looked up. A project's other repositories are never tried. */
  member: z.union([z.strictObject({ workspaceId: Id }), z.strictObject({ repoId: Id })]),
  provider: z.enum(REVIEW_PROVIDERS),
  comparison: ReviewComparison
})
export type ReviewedVersions = z.infer<typeof ReviewedVersions>

export const GitReviewBehaviorParams = ReviewedVersions.extend({
  /** The names `comparison` was read from, so the host can tell when they stand for other code. */
  refs: z.strictObject({ base: RefName, head: RefName }).optional(),
  /** Without this, a read only says what is already known. */
  start: z.boolean().default(false),
  /** With `start`, a failure the host still remembers is tried again. */
  retry: z.boolean().default(false)
})
export type GitReviewBehaviorParams = z.infer<typeof GitReviewBehaviorParams>

const PinnedVersion = z.object({ commit: z.string().nullable(), tree: z.string() })

export const GitReviewBehaviorResultSchema = z.object({
  version: z.literal(1),
  /** The two versions the answer is about; null when the reader learns nothing of them. */
  pinned: z
    .object({
      provider: z.enum(REVIEW_PROVIDERS),
      repoId: z.string().nullable(),
      workspaceId: z.string(),
      mode: z.enum(['merge-base', 'direct', 'snapshots']),
      base: PinnedVersion,
      head: PinnedVersion
    })
    .nullable(),
  /** `refs` now stand for code that differs from `pinned`. */
  moved: z.boolean(),
  behavior: BehaviorReviewStateSchema
})
export type GitReviewBehaviorResult = z.infer<typeof GitReviewBehaviorResultSchema>

export const GitReviewSourceParams = ReviewedVersions.extend({
  side: z.enum(['before', 'after']),
  path: sourceRelativePath,
  line: z.number().int().positive(),
  endLine: z.number().int().positive()
}).refine(({ line, endLine }) => endLine >= line, 'endLine must not come before line')
export type GitReviewSourceParams = z.infer<typeof GitReviewSourceParams>
