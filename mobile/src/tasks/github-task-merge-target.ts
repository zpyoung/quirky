import {
  reviewToMergeFirst,
  type ReviewMergeDependency
} from '../../../src/shared/review-merge-dependency'
import type { DetailPayload, GitHubWorkItem } from './mobile-tasks-provider-detail-types'

/** Loaded details win over the list row, which cannot tell a stacked PR from a dependent one. */
export function gitHubTaskToMergeFirst(
  source: Pick<GitHubWorkItem, 'state' | 'baseRefName' | 'mergeDependency'>,
  detail: DetailPayload | null
): ReviewMergeDependency | null {
  const { baseRefName, mergeDependency } = detail?.provider === 'github' ? detail : source
  return reviewToMergeFirst({ state: source.state, baseRefName, mergeDependency })
}
