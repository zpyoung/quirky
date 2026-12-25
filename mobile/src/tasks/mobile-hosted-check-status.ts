import type {
  PRMergeableState,
  ProviderCheckSummary
} from '../../../src/shared/github/pull-request-types'
import {
  reviewToMergeFirst,
  type ReviewMergeTarget
} from '../../../src/shared/review-merge-dependency'
import {
  getProviderChecksLabel,
  getProviderChecksOutcome
} from '../../../src/shared/provider-check-summary'

export type MobileHostedReviewStatus = ReviewMergeTarget & {
  checksSummary?: ProviderCheckSummary
  reviewDecision?: string | null
  reviewRequests?: readonly unknown[]
  reviewerCount?: number
  mergeable?: PRMergeableState
  mergeStateStatus?: string | null
}

export function getHostedReviewLabel(item: MobileHostedReviewStatus): string {
  if (item.reviewDecision === 'approved' || item.reviewDecision === 'APPROVED') {
    return 'Approved'
  }
  if (item.reviewDecision === 'changes_requested' || item.reviewDecision === 'CHANGES_REQUESTED') {
    return 'Changes requested'
  }
  if (item.reviewDecision === 'review_required' || item.reviewDecision === 'REVIEW_REQUIRED') {
    return 'Review required'
  }
  const reviewerCount = item.reviewerCount ?? item.reviewRequests?.length
  return reviewerCount
    ? `${reviewerCount} reviewer${reviewerCount === 1 ? '' : 's'}`
    : 'No reviewers'
}

export function getHostedMergeLabel(item: MobileHostedReviewStatus): string {
  if (item.mergeable === 'CONFLICTING' || item.mergeStateStatus === 'BLOCKED') {
    return 'Conflicts'
  }
  if (item.mergeStateStatus === 'BEHIND' || item.checksSummary?.state === 'pending') {
    return 'Behind'
  }
  if (item.mergeable === 'MERGEABLE' || item.mergeStateStatus === 'CLEAN') {
    return 'Able to merge'
  }
  return 'Unknown'
}

export function getHostedChecksLabel(item: { checksSummary?: ProviderCheckSummary }): string {
  return getProviderChecksOutcome(item.checksSummary) === 'cancelled'
    ? 'Cancelled'
    : getProviderChecksLabel(item.checksSummary)
}

export function getHostedReviewSignalTone(
  item: MobileHostedReviewStatus,
  signal: 'review' | 'checks' | 'merge'
): 'neutral' | 'success' | 'warning' | 'danger' {
  if (signal === 'review') {
    if (item.reviewDecision === 'approved' || item.reviewDecision === 'APPROVED') {
      return 'success'
    }
    if (
      item.reviewDecision === 'changes_requested' ||
      item.reviewDecision === 'CHANGES_REQUESTED'
    ) {
      return 'danger'
    }
    if (
      item.reviewDecision === 'review_required' ||
      item.reviewDecision === 'REVIEW_REQUIRED' ||
      item.reviewerCount !== undefined ||
      item.reviewRequests?.length
    ) {
      return 'warning'
    }
    return 'neutral'
  }
  if (signal === 'checks') {
    if (getProviderChecksOutcome(item.checksSummary) === 'success') {
      return 'success'
    }
    if (getProviderChecksOutcome(item.checksSummary) === 'failure') {
      return 'danger'
    }
    if (getProviderChecksOutcome(item.checksSummary) === 'pending') {
      return 'warning'
    }
    return 'neutral'
  }
  if (reviewToMergeFirst(item)) {
    return 'warning'
  }
  if (item.mergeable === 'CONFLICTING' || item.mergeStateStatus === 'BLOCKED') {
    return 'danger'
  }
  if (item.mergeStateStatus === 'BEHIND' || item.checksSummary?.state === 'pending') {
    return 'warning'
  }
  if (item.mergeable === 'MERGEABLE' || item.mergeStateStatus === 'CLEAN') {
    return 'success'
  }
  return 'neutral'
}
