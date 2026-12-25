import type { PRInfo } from '../../../../src/shared/github/pull-request-types'
import { reviewToMergeFirst } from '../../../../src/shared/review-merge-dependency'
import { waitingForParentLabel } from '../../session/review-merge-dependency-copy'

export function mobilePrMergeBlockers(pr: PRInfo): string[] {
  const rows: string[] = []
  if (pr.state === 'draft') {
    rows.push('Mark ready for review')
  }
  const mergeFirst = reviewToMergeFirst(pr)
  if (mergeFirst) {
    rows.push(waitingForParentLabel(mergeFirst))
  }
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') {
    rows.push('Resolve merge conflicts')
  }
  if (pr.reviewDecision === 'REVIEW_REQUIRED') {
    rows.push('Review approval required')
  }
  if (pr.reviewDecision === 'CHANGES_REQUESTED') {
    rows.push('Changes requested')
  }
  if (pr.mergeStateStatus === 'BEHIND') {
    rows.push('Update the branch with its base')
  }
  if (pr.mergeQueueRequired) {
    rows.push('GitHub merge queue required')
  }
  if (pr.mergeStateStatus === 'BLOCKED') {
    if (pr.checksStatus === 'failure') {
      rows.push('Checks failing')
    }
    if (pr.checksStatus === 'pending') {
      rows.push('Checks pending')
    }
    if (rows.length === 0) {
      rows.push('GitHub branch protection is blocking merge')
    }
  }
  return rows
}
