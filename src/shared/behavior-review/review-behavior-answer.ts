import type {
  GitReviewBehaviorResult,
  ReviewedVersions
} from '../rpc-contract/review-behavior-params'
import type { BehaviorReviewState } from './behavior-review'

export type ReviewBehaviorState = BehaviorReviewState &
  Pick<GitReviewBehaviorResult, 'pinned' | 'moved'>

/** What a reply says about the versions on screen, or null when it is about another head. */
export function reviewBehaviorAnswer(
  { comparison }: ReviewedVersions,
  { pinned, moved, behavior }: GitReviewBehaviorResult
): ReviewBehaviorState | null {
  const head = comparison.mode === 'snapshots' ? null : comparison.head.toLowerCase()
  return pinned && pinned.head.commit !== head ? null : { ...behavior, pinned, moved }
}
