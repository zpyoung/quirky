import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../../shared/ssh-types'
import { closeTestStores, createSqliteTestStore } from '../../persistence-test-harness'
import { Store } from '../../persistence/loading-store/store'
import { QuirkydHostUnsupportedError } from '../../quirkyd/quirkyd-host-unavailable'
import { RemoteNodeRuntimeNoexecError } from '../../ssh/quirkyd-remote-node-runtime-report'
import { SshConnectionStore } from '../../ssh/connection/ssh-connection-store'
import { resolveHostServerOnConnect } from '../../ssh/ssh-host-server-on-connect'
import { unservedHostServerMessage } from '../../ssh/ssh-host-unserved-status'
import { listQuirkydMigrationSourceCutovers } from '../../ssh/quirkyd-migration-cutover-journal'
import {
  quirkydMigrationCutoverFixture,
  seedQuirkydMigrationJournal
} from '../../ssh/quirkyd-migration-cutover-fixture'

const mocks = vi.hoisted(() => {
  const registry: { current: unknown } = { current: null }
  return {
    registry,
    deploy: vi.fn(),
    tunnel: vi.fn(async () => undefined),
    broadcast: vi.fn()
  }
})
vi.mock('../../../shared/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.5.0', getPath: () => '/tmp/unused' })
}))
vi.mock('../../ssh/targets/ssh-target-registry', () => ({
  getSshTargetRegistryStore: () => mocks.registry.current
}))
vi.mock('../../managed-server/lifecycle/quirkyd-runtime-deployment', () => ({
  createManagedQuirkydEnvironment: mocks.deploy
}))
vi.mock('../../managed-server/lifecycle/quirkyd-managed-tunnel', () => ({
  ensureQuirkydManagedTunnel: mocks.tunnel
}))
vi.mock('../../quirkyd/quirkyd-artifact-materializer', () => ({ hasQuirkydTemplate: () => true }))
vi.mock('./ssh-renderer-broadcast', () => ({ broadcastSshState: mocks.broadcast }))
vi.mock('./ssh-ipc-context', () => ({ getCurrentMainWindow: () => null }))

const { hostServerOnConnectDeps } = await import('./ssh-host-server-on-connect-wiring')
const { connectInFlight } = await import('./ssh-connect-attempt-registry')
const { getSshHostServerStatus } = await import('../../ssh/ssh-host-server-status')

const TARGET: SshTarget = {
  id: 'ssh-box',
  label: 'Box',
  host: 'box.example.com',
  port: 22,
  username: 'me',
  generation: 3
}

let userDataPath: string
let store: Store

beforeEach(() => {
  vi.clearAllMocks()
  userDataPath = mkdtempSync(join(tmpdir(), 'host-server-wiring-'))
  store = createSqliteTestStore(Store, { dataFile: join(userDataPath, 'quirky-data.json') })
  store.addSshTarget(TARGET)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SshConnectionStore wraps the real test store it is given.
  mocks.registry.current = new SshConnectionStore(store as never)
})

afterEach(async () => {
  await closeTestStores()
  rmSync(userDataPath, { recursive: true, force: true })
})

const target = (): SshTarget => store.getSshTarget(TARGET.id)!

describe('connect-time server decision against the real profile', () => {
  it('releases an empty host claim when quirkyd cannot run, and records why', async () => {
    mocks.deploy.mockImplementation(async () => {
      // The real deploy claims the host before it finds the template missing the target.
      store.updateSshTarget(TARGET.id, {
        quirkydFence: { environmentId: 'env-new' },
        quirkydProvisioning: { requestId: 'env-new', name: 'Box' }
      })
      throw new QuirkydHostUnsupportedError('Packaged quirkyd template does not support x')
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await expect(
      resolveHostServerOnConnect(target(), hostServerOnConnectDeps(userDataPath))
    ).resolves.toEqual({
      route: 'unserved',
      reason: 'quirkyd_unavailable',
      detail: 'unsupported_host'
    })
    warn.mockRestore()
    expect(target().quirkydFence).toBeUndefined()
    expect(target().managedServerUnavailable).toEqual({
      reason: 'unsupported_host',
      appVersion: '1.5.0'
    })

    // Not retried on the next connect of the same build.
    mocks.deploy.mockClear()
    await resolveHostServerOnConnect(target(), hostServerOnConnectDeps(userDataPath))
    expect(mocks.deploy).not.toHaveBeenCalled()
  })

  it('does not remember a noexec home, so a connect after the remount deploys', async () => {
    mocks.deploy.mockRejectedValue(new RemoteNodeRuntimeNoexecError('exit 126: Permission denied'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const decision = await resolveHostServerOnConnect(
      target(),
      hostServerOnConnectDeps(userDataPath)
    )
    warn.mockRestore()
    expect(decision).toEqual({
      route: 'unserved',
      reason: 'quirkyd_unavailable',
      detail: 'runtime_noexec'
    })
    // The connect's own error, which the host row shows, names noexec rather than "unsupported".
    expect(decision.route === 'unserved' && unservedHostServerMessage(decision)).toMatch(
      /noexec.*connect again/
    )
    expect(target().managedServerUnavailable).toBeUndefined()

    mocks.deploy.mockClear()
    await resolveHostServerOnConnect(target(), hostServerOnConnectDeps(userDataPath))
    expect(mocks.deploy).toHaveBeenCalledTimes(1)
  })

  it('retries a host an older build kept on the relay', async () => {
    const deps = hostServerOnConnectDeps(userDataPath)
    store.updateSshTarget(TARGET.id, {
      managedServerUnavailable: { reason: 'unsupported_host', appVersion: '1.4.0' }
    })
    expect(deps.recordedUnavailable(target())).toBeNull()
  })

  const addProject = (): void =>
    store.addRepo({
      id: 'repo-1',
      path: '/srv/app',
      displayName: 'App',
      badgeColor: '#737373',
      addedAt: 1,
      kind: 'git',
      connectionId: TARGET.id
    })
  const decide = () => resolveHostServerOnConnect(target(), hostServerOnConnectDeps(userDataPath))

  // Before moving was retired, any saved state sent a host through the move instead of a deploy.
  it('deploys a host that holds only port forwards and an old terminal lease', async () => {
    store.updateSshTarget(TARGET.id, {
      portForwards: [{ localPort: 1, remoteHost: 'localhost', remotePort: 2 }]
    })
    vi.spyOn(store, 'getSshRemotePtyLeases').mockReturnValue([
      { targetId: TARGET.id, ptyId: 'pty-1', state: 'expired', createdAt: 1, updatedAt: 1 }
    ])
    mocks.deploy.mockResolvedValue({ outcome: 'created', environment: { id: 'env-1' } })
    await expect(decide()).resolves.toEqual({ route: 'managed', environmentId: 'env-1' })
  })

  it('refuses a host whose projects this computer still keeps, and deletes none', async () => {
    addProject()
    const decision = await decide()
    expect(decision).toMatchObject({ route: 'unserved', reason: 'refused' })
    expect(decision.route === 'unserved' && decision.detail).toContain('App')
    expect(mocks.deploy).not.toHaveBeenCalled()
    expect(store.getRepos()).toHaveLength(1)
  })

  it('frees a host held for a server an interrupted move never saved', async () => {
    store.updateSshTarget(TARGET.id, { quirkydFence: { environmentId: 'env-lost' } })
    seedQuirkydMigrationJournal(
      userDataPath,
      quirkydMigrationCutoverFixture('m-1', TARGET.id, { environmentId: 'env-lost' })
    )
    mocks.deploy.mockResolvedValue({ outcome: 'created', environment: { id: 'env-1' } })
    await expect(decide()).resolves.toEqual({ route: 'managed', environmentId: 'env-1' })
    expect(target().quirkydFence).toBeUndefined()
    expect(listQuirkydMigrationSourceCutovers(userDataPath)).toEqual([])
  })

  it('never frees a hold that no record explains', async () => {
    store.updateSshTarget(TARGET.id, { quirkydFence: { environmentId: 'env-lost' } })
    await expect(decide()).resolves.toMatchObject({ route: 'unserved', reason: 'refused' })
    expect(target().quirkydFence).toEqual({ environmentId: 'env-lost' })
    expect(mocks.deploy).not.toHaveBeenCalled()
  })

  it('drops progress from a decision whose connect was cancelled', () => {
    const deps = hostServerOnConnectDeps(userDataPath)
    deps.progress(target(), 'deploying')
    expect(getSshHostServerStatus(TARGET.id)).toBeUndefined()
    expect(mocks.broadcast).not.toHaveBeenCalled()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: progress reads only presence.
    connectInFlight.set(TARGET.id, {} as never)
    try {
      deps.progress(target(), 'deploying')
      expect(getSshHostServerStatus(TARGET.id)).toEqual({ kind: 'setting-up', phase: 'deploying' })
      expect(mocks.broadcast).toHaveBeenCalledTimes(1)
    } finally {
      connectInFlight.delete(TARGET.id)
    }
  })
})
