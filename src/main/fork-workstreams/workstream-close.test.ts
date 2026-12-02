import { describe, expect, it } from 'vitest'
import type { Member } from '../../shared/fork-workstreams/workstream-types'
import { buildClosePreview, shouldPreselectRemove, type MemberEvidence } from './workstream-close'

function member(overrides: Partial<Member> = {}): Member {
  return {
    hostId: 'local',
    workspaceKey: 'worktree:repo::/w/api',
    ownership: 'owned',
    repoIdentity: null,
    branch: 'you/x',
    addedAt: '2026-12-01T00:00:00.000Z',
    addedBy: 'orchestrator',
    ...overrides
  }
}

const SAFE: MemberEvidence = {
  exists: true,
  dirtyFileCount: 0,
  unpushedCommitCount: 0,
  review: 'merged'
}

describe('shouldPreselectRemove', () => {
  it('is true only for an owned, clean, fully pushed, merged worktree', () => {
    expect(shouldPreselectRemove(member(), SAFE)).toBe(true)
  })

  it.each<[string, Member, MemberEvidence]>([
    ['attached', member({ ownership: 'attached' }), SAFE],
    ['dirty', member(), { ...SAFE, dirtyFileCount: 2 }],
    ['unpushed', member(), { ...SAFE, unpushedCommitCount: 3 }],
    ['open review', member(), { ...SAFE, review: 'open' }],
    ['no review', member(), { ...SAFE, review: 'none' }],
    ['already gone', member(), { ...SAFE, exists: false }]
  ])('is false when the worktree is %s', (_label, row, evidence) => {
    expect(shouldPreselectRemove(row, evidence)).toBe(false)
  })

  it.each<[string, MemberEvidence]>([
    ['dirty count', { ...SAFE, dirtyFileCount: 'unknown' }],
    ['unpushed count', { ...SAFE, unpushedCommitCount: 'unknown' }],
    ['review', { ...SAFE, review: 'unknown' }]
  ])('is false when the %s could not be read', (_label, evidence) => {
    expect(shouldPreselectRemove(member(), evidence)).toBe(false)
  })
})

describe('buildClosePreview', () => {
  it('reports each member with its evidence and preselects only the safe one', async () => {
    const clean = member({ workspaceKey: 'worktree:repo::/w/api' })
    const unpushed = member({ workspaceKey: 'worktree:repo::/w/web' })
    const docs = member({ workspaceKey: 'folder:docs', ownership: 'attached' })
    const evidence = new Map<Member, MemberEvidence>([
      [clean, SAFE],
      [unpushed, { ...SAFE, unpushedCommitCount: 3 }],
      [docs, SAFE]
    ])

    const preview = await buildClosePreview([clean, unpushed, docs], (row) =>
      Promise.resolve(evidence.get(row) ?? SAFE)
    )

    expect(preview.members.map((row) => [row.member.workspaceKey, row.preselectRemove])).toEqual([
      ['worktree:repo::/w/api', true],
      ['worktree:repo::/w/web', false],
      ['folder:docs', false]
    ])
    expect(preview.members[1]).toMatchObject({ unpushedCommitCount: 3, review: 'merged' })
  })

  it('reads a host that cannot answer as unknown and never preselects it', async () => {
    const preview = await buildClosePreview([member()], () => Promise.reject(new Error('offline')))

    expect(preview.members[0]).toMatchObject({
      dirtyFileCount: 'unknown',
      unpushedCommitCount: 'unknown',
      review: 'unknown',
      preselectRemove: false
    })
  })
})
