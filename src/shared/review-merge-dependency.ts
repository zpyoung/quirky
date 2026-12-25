/** An open review whose head branch is another open review's merge destination. */
export type ReviewMergeDependency = { number: number; headRefName: string }

export type ReviewMergeTarget = {
  state?: string
  baseRefName?: string
  /** Absent when there is none, the provider has no such lookup, or the host predates it. */
  mergeDependency?: ReviewMergeDependency
}

/** The review to merge first; merging before it would land in that review's branch. */
export function reviewToMergeFirst(review: ReviewMergeTarget): ReviewMergeDependency | null {
  const { state, baseRefName, mergeDependency } = review
  // A retargeted review keeps its stale dependency until the next read.
  return state === 'open' && mergeDependency && mergeDependency.headRefName === baseRefName
    ? mergeDependency
    : null
}
