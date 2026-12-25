import { useCallback, useEffect, useState } from 'react'
import type { BehaviorReviewState } from '../../../../shared/behavior-review/behavior-review'
import {
  followBehaviorReview,
  type BehaviorReviewReader
} from '../../../../shared/behavior-review/follow-behavior-review'
import { withoutRequirements } from '../../../../shared/behavior-review/requirement-text'

/**
 * Follows a comparison on its host. `key` names the versions on screen: an answer that comes back
 * for another key is dropped, and null asks nothing.
 */
export function useBehaviorReview<State extends BehaviorReviewState>({
  key,
  read,
  automatic
}: {
  key: string | null
  read: BehaviorReviewReader<State>
  /** Whether to have the host compare without being asked. */
  automatic: boolean
}): { state: State | null; check: () => void } {
  const [answer, setAnswer] = useState<{ key: string; state: State } | null>(null)
  const [asked, setAsked] = useState<{ key: string | null; times: number }>({ key: null, times: 0 })
  const wanted = key !== null && asked.key === key
  const start = automatic || wanted
  useEffect(
    () =>
      key === null
        ? undefined
        : followBehaviorReview(
            read,
            { start, retry: wanted },
            (state) => setAnswer({ key, state }),
            () =>
              setAnswer((known) => known && { ...known, state: withoutRequirements(known.state) })
          ),
    [asked.times, key, read, start, wanted]
  )
  useEffect(
    // "Check again" keeps the key, and the lines on screen until the next ones are there.
    () => () =>
      setAnswer((known) => known && { ...known, state: withoutRequirements(known.state) }),
    [key]
  )
  const check = useCallback(() => setAsked(({ times }) => ({ key, times: times + 1 })), [key])
  return { state: key !== null && answer?.key === key ? answer.state : null, check }
}
