import { expect, it } from 'vitest'
import type { HostedReviewInfo } from '../../../../shared/hosted-review'
import type { Worktree } from '../../../../shared/worktree/types'
import { canUseParentPrChecksHostedReviewCacheEntry } from './parent-pr-checks-hosted-review-cache'

function makeWorktree(overrides: Partial<Worktree>): Worktree {
  return {
    id: 'repo-a::/wt',
    path: '/wt',
    head: 'newer-head',
    branch: 'refs/heads/feature',
    isBare: false,
    isMainWorktree: false,
    repoId: 'repo-a',
    displayName: 'wt',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

function mergedReview(provider: HostedReviewInfo['provider'], number: number): HostedReviewInfo {
  return {
    provider,
    number,
    title: 'Merged work',
    state: 'merged',
    url: 'https://example.test/review',
    status: 'success',
    updatedAt: '2026-11-01T00:00:00Z',
    mergeable: 'UNKNOWN',
    headSha: 'old-head'
  }
}

it('keeps a linked merged GitLab MR after the worktree head moves past headSha', () => {
  const worktree = makeWorktree({ linkedGitLabMR: 9 })
  const review = mergedReview('gitlab', 9)
  expect(
    canUseParentPrChecksHostedReviewCacheEntry(worktree, review, { data: review, fetchedAt: 1 })
  ).toBe(true)
})

it('still rejects a linked merged GitHub PR whose head is not the worktree head', () => {
  const worktree = makeWorktree({ linkedPR: 9 })
  const review = mergedReview('github', 9)
  expect(
    canUseParentPrChecksHostedReviewCacheEntry(worktree, review, { data: review, fetchedAt: 1 })
  ).toBe(false)
})

it('rejects a merged GitLab cache when the linked MR number differs', () => {
  const worktree = makeWorktree({ linkedGitLabMR: 4 })
  const review = mergedReview('gitlab', 9)
  expect(
    canUseParentPrChecksHostedReviewCacheEntry(worktree, review, { data: review, fetchedAt: 1 })
  ).toBe(false)
})
