import { z } from 'zod'
import type {
  HostedReviewCheckSnapshot,
  HostedReviewMergeMethod,
  HostedReviewProviderReadiness,
  HostedReviewSitterActionResult,
  HostedReviewSitterProvider,
  HostedReviewSnapshot
} from '../fork-hosted-review-sitter/types'
import { requiredString } from './rpc-param-primitives'

export const HOSTED_REVIEW_FAILURE_DEFAULT_LINES = 200
/** The most a job's log tail can hold: the shared log slicer keeps at most 200 lines. */
export const HOSTED_REVIEW_FAILURE_MAX_LINES = 200
// older CLIs offered up to 400; the host still takes those and clamps them
const HOSTED_REVIEW_FAILURE_ACCEPTED_LINES = 400

const HostedReviewVerbTarget = z.object({
  worktree: requiredString('Missing worktree selector')
})

export const HostedReviewShow = HostedReviewVerbTarget
export const HostedReviewChecks = HostedReviewVerbTarget

export const HostedReviewFailures = HostedReviewVerbTarget.extend({
  maxLines: z.number().int().positive().max(HOSTED_REVIEW_FAILURE_ACCEPTED_LINES).optional()
})

export const HostedReviewMerge = HostedReviewVerbTarget.extend({
  method: z.enum(['merge', 'squash', 'rebase']).optional(),
  confirm: z.boolean().optional()
})

export const HostedReviewMergeExpectation = z.object({
  url: z.string().min(1),
  headSha: z.string().min(1),
  action: z.enum(['merge', 'enqueue']),
  mergeMethod: z.enum(['merge', 'squash', 'rebase']).nullable()
})

export const HostedReviewMergePinned = HostedReviewVerbTarget.extend({
  method: z.enum(['merge', 'squash', 'rebase']).optional(),
  expected: HostedReviewMergeExpectation
}).strict()

export type HostedReviewMergePin = z.infer<typeof HostedReviewMergeExpectation>

/** Why a worktree has no review to read: a folder workspace, a detached HEAD, or no open PR/MR. */
export type HostedReviewAbsentReason = 'folder' | 'no-branch' | 'no-review'

export type HostedReviewAbsent = { review: null; reason: HostedReviewAbsentReason }

export type HostedReviewShowResult = HostedReviewAbsent | { review: HostedReviewSnapshot }

export type HostedReviewChecksResult =
  | HostedReviewAbsent
  | {
      headSha: string
      checks: readonly HostedReviewCheckSnapshot[]
      checksComplete: boolean
      readiness: HostedReviewProviderReadiness
    }

/** `unavailable` marks a failed check whose provider exposes no job log (status contexts, bridges). */
export type HostedReviewFailureLogState = 'available' | 'empty' | 'error' | 'unavailable'

export type HostedReviewFailedJob = {
  name: string
  url: string | null
  logTail: string | null
  logState: HostedReviewFailureLogState
}

export type HostedReviewFailuresResult =
  | HostedReviewAbsent
  | { headSha: string; jobs: HostedReviewFailedJob[] }

export type HostedReviewMergePreview = {
  provider: HostedReviewSitterProvider
  reviewNumber: number
  url: string
  headSha: string
  draft: boolean
  /** `enqueue` when the provider requires a merge queue. */
  action: 'merge' | 'enqueue'
  mergeMethod: HostedReviewMergeMethod | null
  readiness: HostedReviewProviderReadiness
  checksComplete: boolean
}

export type HostedReviewMergeResult =
  | HostedReviewAbsent
  | { status: 'already-enqueued' }
  | { status: 'needs_confirmation'; preview: HostedReviewMergePreview }
  | { status: 'done'; preview: HostedReviewMergePreview; result: HostedReviewSitterActionResult }
