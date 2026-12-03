import { describe, expect, it, vi } from 'vitest'
import type { WorktreeCardPrDisplay } from '@/components/sidebar/worktree-card-pr-display'
import type { Repo } from '../../../../../shared/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'

vi.mock('@/store', () => ({ useAppStore: vi.fn() }))

import { resolveMemberCheckout, summarizeDeliveryReviews } from './use-member-branch-review'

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

describe('resolveMemberCheckout', () => {
  function repoOn(executionHostId: string): Repo {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host resolution reads only id and executionHostId.
    return { id: 'repo-1', executionHostId } as Repo
  }
  const hostA = worktreeWith({ hostId: 'runtime:a' })
  const hostB = worktreeWith({ hostId: 'runtime:b' })
  const worktreesByRepo = { 'repo-1': [hostA, hostB] }
  const repos = [repoOn('runtime:a'), repoOn('runtime:b')]

  it('resolves the worktree and repo on the member host when ids collide', () => {
    const target = resolveMemberCheckout({
      worktreeId: hostA.id,
      memberHostId: 'runtime:b',
      ownerHostId: null,
      worktreesByRepo,
      repos
    })

    expect(target.worktree).toBe(hostB)
    expect(target.repo).toBe(repos[1])
  })

  it('moves a paired local claim to the owning host', () => {
    const target = resolveMemberCheckout({
      worktreeId: hostA.id,
      memberHostId: 'local',
      ownerHostId: 'runtime:a',
      worktreesByRepo,
      repos
    })

    expect(target.worktree).toBe(hostA)
    expect(target.repo).toBe(repos[0])
  })

  it('resolves a paired nested SSH claim inside its owner and ignores a client-local twin', () => {
    const twin = worktreeWith({ hostId: 'ssh:box' })
    const nested = worktreeWith({ hostId: 'ssh:box', runtimeOwnerEnvironmentId: 'a' })
    const twinRepo = { ...repoOn('ssh:box'), connectionId: 'box' }
    const nestedRepo = { ...repoOn('runtime:a'), connectionId: 'box' }
    const target = resolveMemberCheckout({
      worktreeId: nested.id,
      memberHostId: 'ssh:box',
      ownerHostId: 'runtime:a',
      worktreesByRepo: { 'repo-1': [twin, nested] },
      repos: [twinRepo, nestedRepo]
    })

    expect(target.worktree).toBe(nested)
    expect(target.repo).toBe(nestedRepo)
  })

  it('finds nothing for a paired nested SSH claim when only a client-local twin exists', () => {
    const twin = worktreeWith({ hostId: 'ssh:box' })
    const target = resolveMemberCheckout({
      worktreeId: twin.id,
      memberHostId: 'ssh:box',
      ownerHostId: 'runtime:a',
      worktreesByRepo: { 'repo-1': [twin] },
      repos: [{ ...repoOn('ssh:box'), connectionId: 'box' }]
    })

    expect(target.worktree).toBeNull()
    expect(target.repo).toBeUndefined()
  })

  it('finds nothing when the host does not own the worktree', () => {
    const target = resolveMemberCheckout({
      worktreeId: hostA.id,
      memberHostId: 'runtime:c',
      ownerHostId: null,
      worktreesByRepo,
      repos
    })

    expect(target.worktree).toBeNull()
  })
})
