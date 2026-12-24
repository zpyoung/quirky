import type { HostedReviewInfo } from '../../../../shared/hosted-review'
import type { PRInfo } from '../../../../shared/github/pull-request-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { isGitHubPRSuppressed } from '../../../../shared/worktree/github-pr-suppression'
import {
  getWorktreeCardPrDisplay,
  isCachedMergedBranchPRCurrentForWorktree
} from '../../../../shared/sidebar-list/worktree-card-pr-display'
import type { ParentPrChecksCacheEntry } from './parent-pr-checks-row-types'

export function canUseParentPrChecksHostedReviewCacheEntry(
  worktree: Worktree,
  review: HostedReviewInfo,
  entry: ParentPrChecksCacheEntry<HostedReviewInfo>
): boolean {
  if (review.provider === 'github' && isGitHubPRSuppressed(worktree, review.number)) {
    return false
  }
  const linkedReviewNumber = getLinkedReviewNumberForProvider(worktree, review.provider)
  // Why: only GitHub proves merged-head containment, so a linked merged non-GitHub review stays visible
  // after HEAD moves (#44568), while an unlinked merged cache entry still rejects stale heads.
  const isLinkedNonGitHubReview =
    review.provider !== 'github' && linkedReviewNumber === review.number
  if (
    review.state === 'merged' &&
    !isLinkedNonGitHubReview &&
    !mergedReviewMatchesHead(review, worktree)
  ) {
    return false
  }
  if (hasLinkedReview(worktree)) {
    return linkedReviewNumber === review.number
  }
  if ((entry.linkedReviewHintKey ?? '') !== '') {
    return false
  }
  const display = getWorktreeCardPrDisplay(
    review,
    worktree.linkedPR,
    worktree.linkedGitLabMR ?? null,
    {
      reviewHintKey: entry.linkedReviewHintKey,
      suppressedGitHubPR: worktree.suppressedGitHubPR ?? null
    }
  )
  return display?.provider === review.provider && display.number === review.number
}

function mergedReviewMatchesHead(review: HostedReviewInfo, worktree: Worktree): boolean {
  return isCachedMergedBranchPRCurrentForWorktree(
    {
      number: review.number,
      title: review.title,
      state: review.state,
      url: review.url,
      checksStatus: review.status,
      updatedAt: review.updatedAt,
      mergeable: review.mergeable,
      ...(review.headSha ? { headSha: review.headSha } : {}),
      ...(review.confirmedContainedHeadOid
        ? { confirmedContainedHeadOid: review.confirmedContainedHeadOid }
        : {})
    } satisfies PRInfo,
    worktree
  )
}

function getLinkedReviewNumberForProvider(
  worktree: Worktree,
  provider: HostedReviewInfo['provider']
): number | null {
  switch (provider) {
    case 'github':
      return worktree.linkedPR
    case 'gitlab':
      return worktree.linkedGitLabMR ?? null
    case 'unsupported':
      return null
  }
}

function hasLinkedReview(worktree: Worktree): boolean {
  return worktree.linkedPR != null || worktree.linkedGitLabMR != null
}
