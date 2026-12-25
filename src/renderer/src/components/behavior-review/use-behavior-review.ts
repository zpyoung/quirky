import { useCallback, useEffect, useState } from 'react'
import type { BehaviorReviewState } from '../../../../shared/behavior-review/behavior-review'

const BUILDING_POLL_MS = 1_500
const RETRY_MS = 2_000
const MAX_RETRY_MS = 30_000

/** Reads one comparison from its host; null when the answer is about other versions. */
export type BehaviorReviewReader = (start: boolean) => Promise<BehaviorReviewState | null>

/**
 * Follows a comparison on its host until it settles. `key` names the versions on screen: an answer
 * that comes back for another key is dropped, and null asks nothing. A lost connection keeps what is
 * shown and asks again.
 */
export function useBehaviorReview({
  key,
  read,
  automatic
}: {
  key: string | null
  read: BehaviorReviewReader
  /** Whether to have the host compare without being asked. */
  automatic: boolean
}): { state: BehaviorReviewState | null; check: () => void } {
  const [answer, setAnswer] = useState<{ key: string; state: BehaviorReviewState } | null>(null)
  const [asked, setAsked] = useState<{ key: string | null; times: number }>({ key: null, times: 0 })
  const start = automatic || (key !== null && asked.key === key)
  useEffect(() => {
    if (key === null) {
      return
    }
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let failures = 0
    const again = (delay: number): void => {
      timer = setTimeout(follow, delay)
    }
    const follow = (): void => {
      void read(start).then(
        (state) => {
          if (!current || state === null) {
            return
          }
          failures = 0
          setAnswer({ key, state })
          if (state.state === 'building') {
            again(BUILDING_POLL_MS)
          }
        },
        () => {
          if (current) {
            failures += 1
            again(Math.min(RETRY_MS * 2 ** (failures - 1), MAX_RETRY_MS))
          }
        }
      )
    }
    follow()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [asked.times, key, read, start])
  const check = useCallback(() => setAsked(({ times }) => ({ key, times: times + 1 })), [key])
  return { state: key !== null && answer?.key === key ? answer.state : null, check }
}
