import { useCallback, useEffect } from 'react'
import { readReviewBehavior, type ShownReview } from '@/runtime/review-behavior-client'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostCapabilityState
} from '@/runtime/structured-agent-session-host-capability'
import { useRuntimeHostContact } from '@/runtime/use-runtime-host-contact'
import type { BehaviorReviewAsk } from '../../../../shared/behavior-review/follow-behavior-review'
import type { ReviewBehaviorState } from '../../../../shared/behavior-review/review-behavior-answer'
import { REVIEW_BEHAVIOR_RUNTIME_CAPABILITY } from '../../../../shared/source-control-runtime-capabilities'
import {
  haveSameTrees,
  keepComparison,
  setReviewBehaviorOpen,
  useReviewBehaviorMemory,
  type KeptComparison
} from './review-behavior-memory'
import { useBehaviorReview } from './use-behavior-review'

export type ReviewBehavior = {
  review: ShownReview
  /** Names the versions on screen. */
  key: string
  state: ReviewBehaviorState | null
  /** What was compared before the review got other versions. It never stands for these ones. */
  earlier: KeptComparison | null
  open: boolean
  setOpen: (open: boolean) => void
  check: () => void
}

/**
 * Follows how the two versions in a diff viewer behave differently. Null while there is nothing to
 * offer: no versions, an older host, or no analyzer the reader may use.
 */
export function useReviewBehavior(
  review: ShownReview | null,
  /** Changes when the names the versions were read from may stand for other code. */
  revision: string
): ReviewBehavior | null {
  const target = review?.target ?? null
  const supported =
    useStructuredAgentSessionHostCapabilityState(target, REVIEW_BEHAVIOR_RUNTIME_CAPABILITY) ===
    'supported'
  const contact = useRuntimeHostContact(target)
  const host = target && structuredAgentSessionHostKey(target)
  const subject = review && JSON.stringify([host, review.subject])
  const key = review && supported ? JSON.stringify([host, review.versions]) : null
  const { open, kept } = useReviewBehaviorMemory(subject)
  const others = kept.filter((one) => one.key !== key)
  const { state, check } = useBehaviorReview<ReviewBehaviorState>({
    key,
    read: useCallback(
      async (ask: BehaviorReviewAsk) => (review ? readReviewBehavior(review, ask) : null),
      // A new reader asks again, and the answer on screen stays until that one is there.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [review, revision, contact]
    ),
    // After a push the earlier answer stays, and the reader decides whether to compare again.
    automatic: open && others.length === 0
  })
  useEffect(() => {
    if (subject !== null && key !== null && review && state?.state === 'ready') {
      keepComparison(subject, { key, review, state })
    }
  }, [key, review, state, subject])
  const setOpen = useCallback(
    (next: boolean) => {
      if (subject !== null) {
        setReviewBehaviorOpen(subject, next)
      }
    },
    [subject]
  )
  const refused = state?.state === 'unavailable' ? state.reason : null
  if (!review || key === null || refused === 'not-enabled' || (state === null && !open)) {
    return null
  }
  return {
    review,
    key,
    state,
    // An earlier answer would hide a warning about this one, and lost access ends those as well.
    earlier:
      state?.moved || refused === 'not-granted'
        ? null
        : (others.find((one) => !haveSameTrees(one.state, state)) ?? null),
    open,
    setOpen,
    check
  }
}
