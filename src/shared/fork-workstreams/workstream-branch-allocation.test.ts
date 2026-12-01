import { describe, expect, it } from 'vitest'
import type { Member } from './workstream-types'
import { allocateWorkstreamBranch, normalizeRepoIdentity } from './workstream-branch-allocation'

const IDENTITY = 'github.com/acme/web'

function member(overrides: Partial<Member> = {}): Member {
  return {
    hostId: 'h1',
    workspaceKey: 'worktree:w',
    ownership: 'owned',
    repoIdentity: IDENTITY,
    branch: 'you/x',
    addedAt: '2026-12-01T00:00:00.000Z',
    addedBy: 'orchestrator',
    ...overrides
  }
}

describe('normalizeRepoIdentity', () => {
  it('normalizes ssh and https remotes of one repo to the same string', () => {
    const ssh = normalizeRepoIdentity({
      remoteUrl: 'git@github.com:Acme/Web.git',
      repoId: 'r1',
      hostId: 'h1'
    })
    const https = normalizeRepoIdentity({
      remoteUrl: 'https://github.com/acme/web',
      repoId: 'r2',
      hostId: 'h2'
    })
    expect(ssh).toBe(https)
    expect(ssh).toBe('github.com/acme/web')
  })

  it('strips credentials, trailing slash and .git and lowercases the host', () => {
    expect(
      normalizeRepoIdentity({
        remoteUrl: 'https://user:token@GitHub.com/acme/web.git/',
        repoId: 'r1',
        hostId: 'h1'
      })
    ).toBe('github.com/acme/web')
  })

  it('falls back to repo id and host id without a remote', () => {
    expect(normalizeRepoIdentity({ remoteUrl: null, repoId: 'r1', hostId: 'h1' })).toBe(
      'repo:r1@h1'
    )
  })
})

describe('allocateWorkstreamBranch', () => {
  it.each([
    [0, 'you/x'],
    [1, 'you/x-2'],
    [2, 'you/x-3']
  ])('with %i owned members in the repo returns %s', (count, expected) => {
    const members = Array.from({ length: count }, (_, i) =>
      member({ workspaceKey: `worktree:${i}` })
    )
    expect(allocateWorkstreamBranch({ branchBase: 'you/x', members, repoIdentity: IDENTITY })).toBe(
      expected
    )
  })

  it('does not count attached members, branchless members or other repos', () => {
    const members = [
      member({ ownership: 'attached' }),
      member({ branch: null }),
      member({ repoIdentity: 'github.com/acme/api' })
    ]
    expect(allocateWorkstreamBranch({ branchBase: 'you/x', members, repoIdentity: IDENTITY })).toBe(
      'you/x'
    )
  })
})
