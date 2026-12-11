import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Member } from '../../shared/fork-workstreams/workstream-types'
import {
  buildClosePreview,
  createLocalMemberEvidenceReader,
  readCloseMember,
  shouldPreselectRemove,
  type MemberEvidence
} from './workstream-close'

import { gitExecFileAsync } from '../git/runner'
import { getStatus as actualStatus } from '../git/source-control/status-read'
import { getStatus } from '../git/status'

vi.mock('../git/status', () => ({ getStatus: vi.fn(async () => null) }))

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

describe('owner close preview metadata', () => {
  const worktree = member({ repoIdentity: 'fixture.invalid/unavailable' })
  const folder = member({ workspaceKey: 'folder:shared', ownership: 'attached' })

  function ownerFixture(name: string, hostId: 'local' | 'ssh:other' = 'local') {
    return createLocalMemberEvidenceReader({
      showManagedWorktree: async () => ({
        id: 'repo::/w/api',
        repoId: 'repo',
        hostId,
        path: '/w/api',
        branch: '',
        isMainWorktree: false,
        displayName: `${name} checkout`
      }),
      getHostedReviewForBranch: async () => null,
      listRepos: () => [
        { id: 'repo', executionHostId: 'ssh:other', displayName: 'Other host repository' },
        { id: 'repo', executionHostId: 'local', displayName: `${name} repository` }
      ],
      listFolderWorkspaces: () => [
        {
          id: 'shared',
          connectionId: 'other',
          name: 'Other host folder',
          folderPath: '/fixture/other',
          createdAt: 1,
          projectGroupId: 'g'
        },
        {
          id: 'shared',
          name: `${name} notes`,
          folderPath: '/fixture/notes',
          createdAt: 1,
          projectGroupId: 'g'
        }
      ]
    })
  }

  it('returns different labels for identical Git and folder keys on different owners', async () => {
    const [first, second] = await Promise.all(
      ['North', 'South'].map((name) => buildClosePreview([worktree, folder], ownerFixture(name)))
    )
    expect(first.members).toMatchObject([
      { displayName: 'North checkout', repoLabel: 'North repository' },
      { displayName: 'North notes' }
    ])
    expect(second.members).toMatchObject([
      { displayName: 'South checkout', repoLabel: 'South repository' },
      { displayName: 'South notes' }
    ])
    expect(second.members[1]).not.toHaveProperty('repoLabel')
  })

  it('keeps private checkout evidence on the host and detects a same-count replacement or edit', async () => {
    const path = await mkdtemp(join(tmpdir(), 'workstream-reviewed-close-'))
    try {
      const git = (args: string[]) => gitExecFileAsync(args, { cwd: path })
      await git(['init', '-q'])
      await git([
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '--allow-empty',
        '-qm',
        'fixture'
      ])
      vi.mocked(getStatus).mockImplementation(actualStatus)
      let instanceId = 'first'
      const readEvidence = createLocalMemberEvidenceReader({
        showManagedWorktree: async () => ({
          id: 'repo::/w/api',
          hostId: 'local',
          repoId: 'repo',
          path,
          displayName: 'Fixture checkout',
          branch: '',
          instanceId,
          isMainWorktree: false
        }),
        listFolderWorkspaces: () => [],
        listRepos: () => [{ id: 'repo', displayName: 'Fixture repository' }],
        getHostedReviewForBranch: async () => null
      })
      const file = join(path, 'private-fixture.txt')
      await writeFile(file, 'first state')
      const before = await readCloseMember(worktree, readEvidence, true)
      expect(before).toMatchObject({ removable: true, preview: { dirtyFileCount: 1 } })
      expect(JSON.stringify(before.preview)).not.toMatch(
        /private-fixture\.txt|reviewSnapshot|first state/
      )
      instanceId = 'replaced'
      const replaced = await readCloseMember(worktree, readEvidence, true)
      expect(replaced.preview).toEqual(before.preview)
      expect(replaced.snapshot).not.toEqual(before.snapshot)
      await writeFile(file, 'a different state with the same dirty count')
      const edited = await readCloseMember(worktree, readEvidence, true)
      expect(edited.preview).toEqual(before.preview)
      expect(edited.snapshot).not.toEqual(replaced.snapshot)
    } finally {
      vi.mocked(getStatus).mockReset()
      await rm(path, { recursive: true, force: true })
    }
  })

  it('cannot read a foreign member or a foreign checkout that resolves at the same key', async () => {
    const result = await buildClosePreview(
      [worktree, { ...folder, hostId: 'ssh:other' }],
      ownerFixture('North', 'ssh:other')
    )
    expect(result.members).toMatchObject([
      { review: 'unknown', preselectRemove: false },
      { review: 'unknown', preselectRemove: false }
    ])
    for (const row of result.members) {
      expect(row).not.toHaveProperty('displayName')
      expect(row).not.toHaveProperty('repoLabel')
    }
  })
})
