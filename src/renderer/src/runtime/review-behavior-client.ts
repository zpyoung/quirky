import type {
  BehaviorPassage,
  BehaviorReviewState
} from '../../../shared/behavior-review/behavior-review'
import type { BehaviorReviewAsk } from '../../../shared/behavior-review/follow-behavior-review'
import {
  SOURCE_EXCERPT_MAX_LINES,
  SourceExcerptSchema
} from '../../../shared/behavior-review/source-excerpt'
import {
  GIT_REVIEW_BEHAVIOR_METHOD,
  GIT_REVIEW_SOURCE_METHOD,
  GitReviewBehaviorResultSchema,
  type GitReviewBehaviorParams,
  type GitReviewBehaviorResult,
  type ReviewedVersions
} from '../../../shared/rpc-contract/review-behavior-params'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { callRuntimeRpc } from './runtime-rpc-client'

const READ_TIMEOUT_MS = 30_000

/** The two versions a diff viewer shows. */
export type ShownReview = {
  target: RuntimeClientTarget
  /** Names the branch, pull request or merge request, whatever versions it has. */
  subject: string
  versions: ReviewedVersions
  refs?: GitReviewBehaviorParams['refs']
}

export type ReviewBehaviorState = BehaviorReviewState &
  Pick<GitReviewBehaviorResult, 'pinned' | 'moved'>

/**
 * How the two versions on screen behave differently, or null when the answer is about another head.
 * Call only against a host advertising `REVIEW_BEHAVIOR_RUNTIME_CAPABILITY`. It rejects when the
 * host can't be reached.
 */
export async function readReviewBehavior(
  { target, versions, refs }: ShownReview,
  ask: BehaviorReviewAsk
): Promise<ReviewBehaviorState | null> {
  const reply = GitReviewBehaviorResultSchema.safeParse(
    await callRuntimeRpc<unknown>(
      target,
      GIT_REVIEW_BEHAVIOR_METHOD,
      { ...versions, ...(refs ? { refs } : {}), ...ask },
      { timeoutMs: READ_TIMEOUT_MS }
    )
  )
  if (!reply.success) {
    return { state: 'unavailable', reason: 'failed', pinned: null, moved: false }
  }
  const { pinned, moved, behavior } = reply.data
  const { comparison } = versions
  const head = comparison.mode === 'snapshots' ? null : comparison.head.toLowerCase()
  return pinned && pinned.head.commit !== head ? null : { ...behavior, pinned, moved }
}

/** Lines of a file in one of the two versions; null when the host can't show them. */
export async function readReviewSource(
  { target, versions }: Pick<ShownReview, 'target' | 'versions'>,
  { side, path, line, endLine }: BehaviorPassage
): Promise<{ firstLine: number; lines: string[] } | null> {
  const reply = SourceExcerptSchema.safeParse(
    await callRuntimeRpc<unknown>(
      target,
      GIT_REVIEW_SOURCE_METHOD,
      {
        ...versions,
        side,
        path,
        line,
        endLine: Math.min(endLine, line + SOURCE_EXCERPT_MAX_LINES - 1)
      },
      { timeoutMs: READ_TIMEOUT_MS }
    )
  )
  return reply.data?.ok ? { firstLine: reply.data.firstLine, lines: reply.data.lines } : null
}
