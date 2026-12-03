import { describe, expect, it, vi } from 'vitest'
import type { WorktreeCardPrDisplay } from '@/components/sidebar/worktree-card-pr-display'
import type { Worktree } from '../../../../../shared/worktree/types'

vi.mock('@/store', () => ({ useAppStore: vi.fn() }))

import { summarizeDeliveryReviews } from './use-member-branch-review'

function worktreeWith(overrides: Record<string, unknown> = {}): Worktree {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attachment summaries read only link metadata from a worktree.
  return { id: 'repo-1::/tmp/wt', repoId: 'repo-1', ...overrides } as Worktree
}

const DRAFT: WorktreeCardPrDisplay = {
  provider: 'github',
  number: 42,
  title: 'Tax rows',
  state: 'draft',
  url: 'https://github.com/acme/shop/pull/42',
  status: 'pending'
}

describe('summarizeDeliveryReviews', () => {
  it('counts a draft PR found on the branch when nothing is attached', () => {
    const summary = summarizeDeliveryReviews(worktreeWith(), DRAFT, {})

    expect(summary.total).toBe(1)
    expect(summary.pending).toBe(1)
  })

  it('counts nothing without an attachment or a branch review', () => {
    expect(summarizeDeliveryReviews(worktreeWith(), null, {}).total).toBe(0)
  })

  it('counts a branch review that is also attached once', () => {
    const attached = worktreeWith({
      linkedItems: [
        {
          provider: 'github',
          type: 'pr',
          number: 42,
          title: 'Tax rows',
          url: 'https://github.com/acme/shop/pull/42'
        }
      ]
    })

    expect(summarizeDeliveryReviews(attached, DRAFT, {}).total).toBe(1)
  })

  it('adds a branch review to a different attached review', () => {
    const attached = worktreeWith({
      linkedItems: [
        {
          provider: 'github',
          type: 'pr',
          number: 7,
          title: 'Older',
          url: 'https://github.com/acme/shop/pull/7'
        }
      ]
    })

    expect(summarizeDeliveryReviews(attached, DRAFT, {}).total).toBe(2)
  })
})
