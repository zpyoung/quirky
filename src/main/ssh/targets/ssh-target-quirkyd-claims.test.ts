import { describe, expect, it, vi } from 'vitest'
import { getManagedQuirkydFenceEnvironmentId } from '../../../shared/managed-quirkyd-ssh-owner'
import type { SshRemotePtyLease, SshTarget } from '../../../shared/ssh-types'
import { SshTargetQuirkydClaims } from './ssh-target-quirkyd-claims'
import { emptyDependentStateStore } from './ssh-target-quirkyd-dependents-fixture'

type SetupOptions = {
  target?: Partial<SshTarget>
  repos?: { id: string; path: string; displayName: string }[]
  folders?: { id: string; name: string; folderPath: string }[]
  leases?: Partial<SshRemotePtyLease>[]
}

function setup(options: SetupOptions = {}) {
  let target: SshTarget = {
    id: 'ssh-1',
    label: 'Builder',
    host: 'builder',
    port: 22,
    username: 'dev',
    ...options.target
  }
  const flush = vi.fn(async () => {})
  const rows = { connectionId: 'ssh-1' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preflight reads only id, name, folderPath and connectionId.
  const folders = (options.folders ?? []).map((f) => ({ ...f, ...rows })) as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preflight reads only id, path, displayName, kind and connectionId.
  const repos = (options.repos ?? []).map((r) => ({ ...r, ...rows })) as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preflight reads only ptyId and state.
  const leases = (options.leases ?? []) as never
  const claims = new SshTargetQuirkydClaims({
    ...emptyDependentStateStore(),
    allocateSshTargetGeneration: () => 4,
    flushPendingOrThrowAsync: flush,
    getFolderWorkspaces: () => folders,
    getRepos: () => repos,
    getSshRemotePtyLeases: () => leases,
    getSshTarget: (id) => (id === target.id ? target : undefined),
    getSshTargets: () => [target],
    updateSshTarget: (_id, updates) => (target = { ...target, ...updates })
  })
  return { claims, flush, current: () => target }
}

describe('managed quirkyd SSH target claims', () => {
  it('claims an empty target with a generation and a resumable provisioning intent', () => {
    const { claims, current } = setup()
    const claimed = claims.claim('ssh-1', 'environment-1', {
      deployName: 'Managed',
      ownerRecorded: false
    })
    expect(getManagedQuirkydFenceEnvironmentId(claimed)).toBe('environment-1')
    expect(claimed.generation).toBe(4)
    expect(current().quirkydProvisioning).toEqual({ requestId: 'environment-1', name: 'Managed' })
  })

  it('is idempotent for its own environment and keeps an earlier provisioning request', () => {
    const { claims } = setup({
      target: {
        generation: 2,
        quirkydFence: { environmentId: 'environment-1' },
        quirkydProvisioning: { requestId: 'request-1', name: 'From dialog' }
      }
    })
    const claimed = claims.claim('ssh-1', 'environment-1', {
      deployName: 'Other name',
      ownerRecorded: true
    })
    expect(claimed.generation).toBe(2)
    expect(claimed.quirkydProvisioning).toEqual({ requestId: 'request-1', name: 'From dialog' })
  })

  it('will not reuse its own owner without the durable record that explains it', () => {
    const { claims, current } = setup({
      target: { generation: 2, quirkydFence: { environmentId: 'environment-1' } }
    })
    expect(() =>
      claims.claim('ssh-1', 'environment-1', { deployName: 'Managed', ownerRecorded: false })
    ).toThrow('no record explains why')
    expect(current().quirkydProvisioning).toBeUndefined()
  })

  it("claims a recipe VM's target: its runtime owns the host's lifecycle, not its server", () => {
    const { claims } = setup({
      target: { owner: { type: 'on-demand-runtime', runtimeId: 'vm-1' } }
    })
    expect(claims.preflight('ssh-1')).toMatchObject({ claimable: true, blockers: [] })
    expect(
      getManagedQuirkydFenceEnvironmentId(
        claims.claim('ssh-1', 'environment-1', { deployName: 'VM', ownerRecorded: false })
      )
    ).toBe('environment-1')
  })

  it('claims for SSH access without recording a provisioning intent', () => {
    const { claims } = setup({ target: { generation: 1 } })
    expect(
      claims.claim('ssh-1', 'environment-1', { ownerRecorded: false }).quirkydProvisioning
    ).toBeUndefined()
  })

  it.each<[string, SetupOptions, string]>([
    ['another owner', { target: { quirkydFence: { environmentId: 'other' } } }, 'already owned'],
    [
      'direct SSH repositories',
      { repos: [{ id: 'repo-1', path: '/srv/app', displayName: 'app' }] },
      'projects for this host itself: app. '
    ],
    [
      'folder workspaces',
      { folders: [{ id: 'folder-1', name: 'scratch', folderPath: '/srv/scratch' }] },
      'projects for this host itself: scratch. '
    ]
  ])('refuses a target with %s and leaves it unclaimed', (_label, options, message) => {
    const { claims, current } = setup(options)
    expect(claims.preflight('ssh-1').claimable).toBe(false)
    expect(() =>
      claims.claim('ssh-1', 'environment-1', { deployName: 'Managed', ownerRecorded: false })
    ).toThrow(message)
    expect(current().quirkydProvisioning).toBeUndefined()
  })

  const leftovers: SetupOptions = {
    leases: [{ ptyId: 'pty-1', state: 'detached' }],
    target: { portForwards: [{ localPort: 1, remoteHost: 'localhost', remotePort: 2 }] }
  }

  it('sets a server up over saved forwards and leases, which stay on this computer', () => {
    const { claims } = setup(leftovers)
    expect(claims.deployRefusal('ssh-1')).toBeNull()
    const claimed = claims.claim('ssh-1', 'environment-1', {
      deployName: 'Managed',
      ownerRecorded: false
    })
    expect(claimed.quirkydFence).toEqual({ environmentId: 'environment-1' })
    expect(claimed.portForwards).toHaveLength(1)
  })

  it('still refuses SSH access to a host with any saved state', () => {
    const { claims, current } = setup(leftovers)
    expect(() => claims.claim('ssh-1', 'environment-1', { ownerRecorded: false })).toThrow(
      'port forwards'
    )
    expect(current().quirkydFence).toBeUndefined()
  })

  it('counts terminated and expired leases too, since they still name this host', () => {
    const { claims } = setup({
      leases: [
        { ptyId: 'a', state: 'terminated' },
        { ptyId: 'b', state: 'expired' }
      ]
    })
    expect(claims.preflight('ssh-1').blockers).toEqual([
      {
        code: 'quirkyd_migration_dependent_state',
        dependencies: [
          { kind: 'terminal-lease', count: 2, names: ['a (terminated)', 'b (expired)'] }
        ]
      }
    ])
  })

  it('reports an unknown target as a registration blocker', () => {
    const { claims } = setup()
    expect(claims.preflight('missing').blockers).toEqual([
      { code: 'quirkyd_migration_target_not_found' }
    ])
  })

  it('releases only its own claim and clears the provisioning intent', () => {
    const { claims, current } = setup()
    claims.claim('ssh-1', 'environment-1', { deployName: 'Managed', ownerRecorded: false })
    expect(claims.release('ssh-1', 'environment-2')).toBeNull()
    expect(claims.release('ssh-1', 'environment-1')).toMatchObject({
      quirkydFence: undefined,
      quirkydProvisioning: undefined
    })
    expect(current().quirkydFence).toBeUndefined()
  })

  it('lifts a Stop and remove hold once the user sets a server up again', () => {
    const { claims, current } = setup()
    claims.claim('ssh-1', 'environment-1', { deployName: 'Managed', ownerRecorded: false })
    claims.releaseForUserRemoval('ssh-1', 'environment-1')
    expect(current().managedServerRemoved).toBeDefined()

    claims.claim('ssh-1', 'environment-2', { deployName: 'Managed', ownerRecorded: false })
    expect(current().managedServerRemoved).toBeUndefined()
    // a later release that is not a user removal must not bring the overridden hold back
    claims.release('ssh-1', 'environment-2')
    expect(current().managedServerRemoved).toBeUndefined()
  })

  it('flushes without draining to a stable generation', async () => {
    const { claims, flush } = setup()
    await claims.flush()
    expect(flush).toHaveBeenCalledWith({ signal: undefined, drainToStableGeneration: false })
  })
})
