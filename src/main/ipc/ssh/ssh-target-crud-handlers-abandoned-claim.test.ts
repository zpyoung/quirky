import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../../shared/ssh-types'

const mocks = vi.hoisted(() => ({
  targets: new Map<string, SshTarget>(),
  savedIds: vi.fn<() => Set<string> | null>(),
  pendingMigrations: vi.fn<() => { sshTargetId: string }[]>(() => []),
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test assigns remove before any handler runs.
  mutations: {} as { remove?: (id: string) => Promise<void> },
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers register themselves into this map at mock time.
  handlers: {} as Record<string, (_event: unknown, args: unknown) => unknown>
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (_event: unknown, args: unknown) => unknown) =>
      void (mocks.handlers[channel] = fn)
  }
}))
vi.mock('../../ssh/targets/ssh-target-registry', () => ({
  getSshTargetRegistryStore: () => ({
    getTarget: (id: string) => mocks.targets.get(id),
    removeTarget: (id: string) => mocks.targets.delete(id),
    lastRepoReadoptions: []
  }),
  setSshTargetMutations: (mutations: { remove: (id: string) => Promise<void> }) => {
    mocks.mutations.remove = mutations.remove
  }
}))
vi.mock('./ssh-session-teardown', async () => {
  const { runTargetLifecycle } = await import('./ssh-target-lifecycle-queue')
  return {
    removeRegisteredSshTarget: (id: string, prepare?: () => Promise<void>) =>
      runTargetLifecycle(id, async () => {
        await prepare?.()
        mocks.targets.delete(id)
      })
  }
})
vi.mock('../../managed-server/lifecycle/quirkyd-managed-tunnel', () => ({
  closeQuirkydManagedTunnel: vi.fn(async () => undefined)
}))
vi.mock('../desktop-browser-bridge-reconcile', () => ({
  requestDesktopBrowserBridgeReconcile: vi.fn()
}))
vi.mock('./ssh-ipc-context', () => ({ getCurrentMainWindow: () => null, connectionManager: null }))
vi.mock('../runtime-environments/runtime-environment-saved-ids', () => ({
  readSavedRuntimeEnvironmentIds: mocks.savedIds
}))
vi.mock('../../managed-server/lifecycle/quirkyd-managed-migration-status', () => ({
  listPendingManagedQuirkydMigrations: mocks.pendingMigrations
}))
vi.mock('../../../shared/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => '/user-data' })
}))

const { registerSshTargetCrudHandlers } = await import('./ssh-target-crud-handlers')
const { runTargetLifecycle } = await import('./ssh-target-lifecycle-queue')

const MANAGED_HOST_REFUSAL = /Quirky runs on this host/

function seedClaimedTarget(environmentId: string): void {
  mocks.targets.set('ssh-1', {
    id: 'ssh-1',
    label: 'box',
    host: 'box',
    port: 22,
    username: '',
    quirkydFence: { environmentId },
    quirkydProvisioning: { requestId: environmentId, name: 'box' }
  })
}

const remove = (): Promise<void> => mocks.mutations.remove!('ssh-1')

describe('removing an SSH host that a managed server claim names', () => {
  beforeEach(() => {
    mocks.targets.clear()
    mocks.savedIds.mockReset()
    mocks.pendingMigrations.mockReset().mockReturnValue([])
    registerSshTargetCrudHandlers()
  })

  it('removes the host when the claimed server is no longer saved', async () => {
    seedClaimedTarget('gone-env')
    mocks.savedIds.mockReturnValue(new Set(['other-env']))

    await remove()

    expect(mocks.targets.has('ssh-1')).toBe(false)
  })

  it.each([
    ['the claimed server is saved', new Set(['gone-env'])],
    ['the saved servers cannot be read', null]
  ])('keeps the host when %s', async (_case, saved) => {
    seedClaimedTarget('gone-env')
    mocks.savedIds.mockReturnValue(saved)

    await expect(remove()).rejects.toThrow(MANAGED_HOST_REFUSAL)
    expect(mocks.targets.has('ssh-1')).toBe(true)
  })

  it.each([
    ['a move to its server is pending', () => [{ sshTargetId: 'ssh-1' }]],
    [
      'the migration journal cannot be read',
      () => {
        throw new Error('unreadable journal')
      }
    ]
  ])('keeps the host while %s', async (_case, pending) => {
    seedClaimedTarget('gone-env')
    mocks.savedIds.mockReturnValue(new Set())
    mocks.pendingMigrations.mockImplementation(pending)

    await expect(remove()).rejects.toThrow(MANAGED_HOST_REFUSAL)
    expect(mocks.targets.has('ssh-1')).toBe(true)
  })

  it('keeps a direct host that a deploy queued ahead of the removal claims', async () => {
    mocks.targets.set('ssh-1', { id: 'ssh-1', label: 'box', host: 'box', port: 22, username: '' })
    mocks.savedIds.mockReturnValue(new Set(['new-env']))
    let finishDeploy!: () => void
    const deploy = runTargetLifecycle('ssh-1', async () => {
      await new Promise<void>((resolve) => (finishDeploy = resolve))
      seedClaimedTarget('new-env')
    })

    const removal = remove()
    finishDeploy()
    await deploy
    await expect(removal).rejects.toThrow(MANAGED_HOST_REFUSAL)
    expect(mocks.targets.has('ssh-1')).toBe(true)
  })

  it('refuses at once while a deploy holds the host', async () => {
    seedClaimedTarget('new-env')
    mocks.savedIds.mockReturnValue(new Set())
    let finishDeploy!: () => void
    const deploy = runTargetLifecycle('ssh-1', async () => {
      await new Promise<void>((resolve) => (finishDeploy = resolve))
    })

    await expect(remove()).rejects.toThrow(MANAGED_HOST_REFUSAL)
    expect(mocks.savedIds).not.toHaveBeenCalled()
    finishDeploy()
    await deploy
    expect(mocks.targets.has('ssh-1')).toBe(true)
  })
})

describe('checking an SSH host removal without removing it', () => {
  beforeEach(() => {
    mocks.targets.clear()
    mocks.savedIds.mockReset()
    mocks.pendingMigrations.mockReset().mockReturnValue([])
    registerSshTargetCrudHandlers()
  })

  const check = (): unknown => mocks.handlers['ssh:checkRemoveTarget'](null, { id: 'ssh-1' })

  it('refuses a managed host and changes nothing', async () => {
    seedClaimedTarget('saved-env')
    mocks.savedIds.mockReturnValue(new Set(['saved-env']))

    await expect(check()).rejects.toThrow(MANAGED_HOST_REFUSAL)
    expect(mocks.targets.has('ssh-1')).toBe(true)
  })

  it('refuses a host it no longer knows, so its workspaces are not forgotten', async () => {
    await expect(check()).rejects.toThrow('This host was already removed.')
  })

  it('passes a direct host without removing it', async () => {
    mocks.targets.set('ssh-1', { id: 'ssh-1', label: 'box', host: 'box', port: 22, username: '' })
    mocks.savedIds.mockReturnValue(new Set())

    await expect(check()).resolves.toBeUndefined()
    expect(mocks.targets.has('ssh-1')).toBe(true)
  })
})
