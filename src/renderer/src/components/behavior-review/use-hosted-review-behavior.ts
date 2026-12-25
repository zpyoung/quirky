import { useMemo } from 'react'
import type { ShownReview } from '@/runtime/review-behavior-client'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { useReviewBehavior, type ReviewBehavior } from './use-review-behavior'

const isCommit = (id: string | null | undefined): id is string =>
  /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(id ?? '')

/** The behavioral changes of a pull request or merge request, from the commits its host named. */
export function useHostedReviewBehavior({
  target,
  provider,
  repoId,
  number,
  baseSha,
  headSha
}: {
  /** The computer that has the repository, or null while that is unclear. */
  target: RuntimeClientTarget | null
  provider: 'github' | 'gitlab'
  repoId: string | null | undefined
  number: number
  baseSha: string | null | undefined
  headSha: string | null | undefined
}): ReviewBehavior | null {
  const review = useMemo(
    (): ShownReview | null =>
      target && repoId
        ? {
            target,
            subject: JSON.stringify([repoId, provider, number]),
            versions: {
              member: { repoId },
              provider,
              comparison:
                isCommit(baseSha) && isCommit(headSha)
                  ? { mode: 'merge-base', base: baseSha, head: headSha }
                  : { mode: 'unpinned' }
            }
          }
        : null,
    [baseSha, headSha, number, provider, repoId, target]
  )
  // The provider named these commits, so no local branch says whether they are the latest.
  return useReviewBehavior(review, '')
}
