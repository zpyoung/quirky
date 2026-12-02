import { describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../shared/repo-types'
import {
  remoteFolderExists,
  repoIdentityOnHost,
  remoteWorktreeExists,
  type HostReadRuntime
} from './workstream-host-reads'

const SSH_HOST = 'ssh:build'
const PEER_HOST = 'runtime:env-1'
const WORKTREE_KEY = 'worktree:api::/srv/api'

function sshRepo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'api',
    path: '/srv/api',
    displayName: 'api',
    badgeColor: '#000000',
    addedAt: 1,
    executionHostId: SSH_HOST,
    connectionId: 'build',
    ...overrides
  }
}

function runtimeWith(overrides: Partial<HostReadRuntime> = {}): HostReadRuntime {
  return {
    listRepos: () => [],
    listDetectedManagedWorktrees: () => Promise.reject(new Error('not used')),
    resolveOrchestrationWorkerServer: (selector) => ({
      environmentId: selector,
      pairingRevision: 3
    }),
    callOrchestrationWorkerServer: () => Promise.reject(new Error('not used')),
    ...overrides
  }
}

describe('repo identity across hosts', () => {
  it('reads the origin a peer runtime reports, pinned to the resolved pairing', async () => {
    const call = vi.fn().mockResolvedValue({
      repo: {
        gitRemoteIdentity: {
          remoteName: 'origin',
          remoteUrl: 'git@github.com:Acme/api.git'
        }
      }
    })
    const runtime = runtimeWith({ callOrchestrationWorkerServer: call })

    await expect(repoIdentityOnHost(runtime, { hostId: PEER_HOST, repoId: 'api' })).resolves.toBe(
      'github.com/acme/api'
    )
    expect(call).toHaveBeenCalledWith(
      'env-1',
      'repo.show',
      { repo: 'id:api' },
      expect.any(Number),
      undefined,
      { expectedEnvironmentPairingRevision: 3 }
    )
  })

  it('falls back to the host-scoped identity when the peer is unreachable or has no origin', async () => {
    const unreachable = runtimeWith({
      callOrchestrationWorkerServer: () => Promise.reject(new Error('peer offline'))
    })
    const noOrigin = runtimeWith({
      callOrchestrationWorkerServer: () =>
        Promise.resolve({
          repo: { gitRemoteIdentity: { remoteName: 'upstream', remoteUrl: 'git@github.com:a/b' } }
        })
    })

    await expect(
      repoIdentityOnHost(unreachable, { hostId: PEER_HOST, repoId: 'api' })
    ).resolves.toBe(`repo:api@${PEER_HOST}`)
    await expect(repoIdentityOnHost(noOrigin, { hostId: PEER_HOST, repoId: 'api' })).resolves.toBe(
      `repo:api@${PEER_HOST}`
    )
  })

  it('uses the origin an SSH repo row recorded, and the host-scoped identity without one', async () => {
    const recorded = runtimeWith({
      listRepos: () => [
        sshRepo({
          gitRemoteIdentity: {
            canonicalKey: 'github.com/acme/api',
            remoteName: 'origin',
            remoteUrl: 'https://github.com/acme/api.git'
          }
        })
      ]
    })

    await expect(repoIdentityOnHost(recorded, { hostId: SSH_HOST, repoId: 'api' })).resolves.toBe(
      'github.com/acme/api'
    )
    await expect(
      repoIdentityOnHost(runtimeWith({ listRepos: () => [sshRepo()] }), {
        hostId: SSH_HOST,
        repoId: 'api'
      })
    ).resolves.toBe(`repo:api@${SSH_HOST}`)
  })
})

describe('worktree existence on another host', () => {
  const peerListing = (authoritative: boolean, ids: string[]) =>
    Promise.resolve({ authoritative, worktrees: ids.map((id) => ({ id })) })

  it('asks the peer runtime and trusts only an authoritative listing', async () => {
    const member = { hostId: PEER_HOST, workspaceKey: WORKTREE_KEY }
    const peer = (authoritative: boolean, ids: string[]) =>
      runtimeWith({ callOrchestrationWorkerServer: () => peerListing(authoritative, ids) })

    await expect(remoteWorktreeExists(peer(true, ['api::/srv/api']), member)).resolves.toBe(true)
    await expect(remoteWorktreeExists(peer(true, ['api::/srv/other']), member)).resolves.toBe(false)
    await expect(remoteWorktreeExists(peer(false, []), member)).resolves.toBe('unverified')
  })

  it('cannot verify a member when the peer is unreachable or answers with something else', async () => {
    const member = { hostId: PEER_HOST, workspaceKey: WORKTREE_KEY }

    await expect(
      remoteWorktreeExists(
        runtimeWith({ callOrchestrationWorkerServer: () => Promise.reject(new Error('offline')) }),
        member
      )
    ).resolves.toBe('unverified')
    await expect(
      remoteWorktreeExists(
        runtimeWith({ callOrchestrationWorkerServer: () => Promise.resolve({ unexpected: true }) }),
        member
      )
    ).resolves.toBe('unverified')
  })

  it('lists an SSH host through the catalog and treats a missing repo or failed scan as unverified', async () => {
    const member = { hostId: SSH_HOST, workspaceKey: WORKTREE_KEY }
    const detected = vi.fn().mockReturnValue(peerListing(true, []))
    const ssh = runtimeWith({
      listRepos: () => [sshRepo()],
      listDetectedManagedWorktrees: detected
    })

    await expect(remoteWorktreeExists(ssh, member)).resolves.toBe(false)
    expect(detected).toHaveBeenCalledWith('id:api', 'build')
    await expect(remoteWorktreeExists(runtimeWith(), member)).resolves.toBe('unverified')
    await expect(
      remoteWorktreeExists(
        runtimeWith({
          listRepos: () => [sshRepo()],
          listDetectedManagedWorktrees: () => Promise.reject(new Error('ssh closed'))
        }),
        member
      )
    ).resolves.toBe('unverified')
  })
})

describe('folder existence on a paired runtime', () => {
  const member = { hostId: PEER_HOST, workspaceKey: 'folder:docs' }

  it('asks the peer for its folder catalog, pinned to the resolved pairing', async () => {
    const call = vi.fn().mockResolvedValue({ folderWorkspaces: [{ id: 'docs' }, { id: 'notes' }] })

    await expect(
      remoteFolderExists(runtimeWith({ callOrchestrationWorkerServer: call }), member)
    ).resolves.toBe(true)
    await expect(
      remoteFolderExists(runtimeWith({ callOrchestrationWorkerServer: call }), {
        ...member,
        workspaceKey: 'folder:gone'
      })
    ).resolves.toBe(false)
    expect(call).toHaveBeenCalledWith(
      'env-1',
      'folderWorkspace.list',
      {},
      expect.any(Number),
      undefined,
      { expectedEnvironmentPairingRevision: 3 }
    )
  })

  it('is unverified when the peer cannot answer or answers in an unknown shape', async () => {
    await expect(
      remoteFolderExists(
        runtimeWith({ callOrchestrationWorkerServer: () => Promise.reject(new Error('offline')) }),
        member
      )
    ).resolves.toBe('unverified')
    await expect(
      remoteFolderExists(
        runtimeWith({ callOrchestrationWorkerServer: () => Promise.resolve({ unexpected: true }) }),
        member
      )
    ).resolves.toBe('unverified')
  })
})
