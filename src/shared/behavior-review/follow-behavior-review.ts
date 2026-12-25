import type { BehaviorReviewState } from './behavior-review'

const BUILDING_POLL_MS = 1_500
const RETRY_MS = 2_000
const MAX_RETRY_MS = 30_000

export type BehaviorReviewAsk = {
  /** Has the host compare, instead of only saying what it knows. */
  start: boolean
  /** Has it try again after a failure it would otherwise keep answering with for a while. */
  retry: boolean
}

/** Reads one comparison from its host; null when the answer is about other versions. */
export type BehaviorReviewReader<State extends BehaviorReviewState = BehaviorReviewState> = (
  ask: BehaviorReviewAsk
) => Promise<State | null>

/**
 * Reads a comparison until it settles, and again after a lost connection. Once the returned function
 * was called, a reply that was still on its way tells nobody.
 */
export function followBehaviorReview<State extends BehaviorReviewState>(
  read: BehaviorReviewReader<State>,
  { start, retry }: BehaviorReviewAsk,
  tell: (state: State) => void
): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  let retries = retry
  const ask = (): void => {
    void read({ start, retry: retries }).then(
      (state) => {
        if (stopped || state === null) {
          return
        }
        failures = 0
        retries = false
        tell(state)
        if (state.state === 'building') {
          timer = setTimeout(ask, BUILDING_POLL_MS)
        }
      },
      () => {
        if (!stopped) {
          timer = setTimeout(ask, Math.min(RETRY_MS * 2 ** failures, MAX_RETRY_MS))
          failures += 1
        }
      }
    )
  }
  ask()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
