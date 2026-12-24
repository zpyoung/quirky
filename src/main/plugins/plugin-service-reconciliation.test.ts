import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KeybindingOverrides } from '../../shared/keybindings'
import { pluginManifestSchema, type PluginManifest } from '../../shared/plugins/plugin-manifest'
import type { PluginWorkerHandle } from './plugin-host-process'
import { PluginService } from './plugin-service'
import type { PluginWorkerFactory } from './plugin-worker-manager'
import { isInvalidDiscoveredPlugin } from './plugin-discovery'
import { PluginContentVerifier } from './plugin-content-integrity'
import { buildPluginList } from './plugin-list-projection'
import { emptyPluginLockfile } from '../../shared/plugins/plugin-install-lockfile'

const roots: string[] = []
const services: PluginService[] = []
const pluginKey = 'quirky-samples.demo'

function manifest(options: { main?: string; capabilities?: PluginManifest['capabilities'] } = {}) {
  return pluginManifestSchema.parse({
    manifestVersion: 1,
    id: 'demo',
    publisher: 'quirky-samples',
    name: 'Demo',
    version: '1.0.0',
    engines: { quirky: '>=1.0.0' },
    pluginApi: 1,
    main: options.main ?? 'worker.js',
    contributes: {
      panels: [{ id: 'panel', title: 'Panel', entry: 'panel.html' }],
      commands: [{ id: 'run', title: 'Run' }],
      events: []
    },
    capabilities: options.capabilities ?? []
  })
}

async function pluginRoot(pluginManifest = manifest()): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'quirky-plugin-reconcile-'))
  roots.push(root)
  await writeFile(join(root, 'quirky-plugin.json'), JSON.stringify(pluginManifest))
  await writeFile(join(root, 'worker.js'), 'export default async function () {}')
  await writeFile(join(root, 'worker-v2.js'), 'export default async function () {}')
  await writeFile(join(root, 'panel.html'), '<h1>Panel</h1>')
  return root
}

function testWorker(): PluginWorkerHandle & { dispose: ReturnType<typeof vi.fn> } {
  return {
    commands: ['run'],
    invokeCommand: vi.fn(async () => null),
    deliverEvent: vi.fn(),
    lastActivityAt: () => Date.now(),
    inFlightCount: () => 0,
    dispose: vi.fn(async () => undefined),
    kill: vi.fn(),
    onExit: vi.fn()
  }
}

function createHarness(root: string, projectId?: string, userDataPath = root) {
  let enabled = true
  let disabled: string[] = []
  let devPaths = [root]
  const consents: Record<string, string> = {}
  const workers: ReturnType<typeof testWorker>[] = []
  const factory = vi.fn<PluginWorkerFactory>(async () => {
    const handle = testWorker()
    workers.push(handle)
    return handle
  })
  const service = new PluginService({
    userDataPath,
    hostVersion: '1.4.0',
    projectId,
    isPluginSystemEnabled: () => enabled,
    getDisabledPlugins: () => disabled,
    getPluginConsents: () => consents,
    getDevPluginPaths: () => devPaths,
    workerFactory: factory
  })
  services.push(service)
  return {
    service,
    factory,
    workers,
    consents,
    setEnabled: (value: boolean) => {
      enabled = value
    },
    setDisabled: (value: string[]) => {
      disabled = value
    },
    setDevPaths: (value: string[]) => {
      devPaths = value
    }
  }
}

async function approveFolders(service: PluginService, consents: Record<string, string>) {
  await service.initialize()
  for (const plugin of service.getDiscovered()) {
    if (isInvalidDiscoveredPlugin(plugin) || !plugin.grantKey) {
      throw new Error(
        `Expected a development folder with a source-specific grant: ${JSON.stringify(plugin)}`
      )
    }
    consents[plugin.grantKey] = plugin.consentFingerprint
  }
  await service.reconcileActivationState()
}

async function activate(service: PluginService, consents: Record<string, string>) {
  await approveFolders(service, consents)
  await service.invokeCommand(pluginKey, 'run')
}

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await Promise.all(services.splice(0).map((service) => service.dispose()))
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('PluginService worker reconciliation', () => {
  it('"I expected only Roundtable to stop": isolates a pending update from peer activations', async () => {
    const peers = await Promise.all(
      ['Issues', 'Pipelines', 'Workstreams'].map(async (name) => ({
        key: `quirky.${name.toLowerCase()}`,
        root: await pluginRoot({ ...manifest(), publisher: 'quirky', id: name.toLowerCase(), name })
      }))
    )
    const roundtableManifest = pluginManifestSchema.parse({
      ...manifest(),
      pluginApi: 2,
      requires: { commands: 1, pullRequests: 1 },
      publisher: 'workday',
      id: 'roundtable',
      name: 'Roundtable'
    })
    const roundtableRoot = await pluginRoot(roundtableManifest)
    const profile = await mkdtemp(join(tmpdir(), 'quirky-incident-profile-'))
    roots.push(profile)
    const harness = createHarness(roundtableRoot, 'w-107', profile)
    const { service, consents, factory, workers } = harness
    harness.setDevPaths([...peers.map((peer) => peer.root), roundtableRoot])
    await approveFolders(service, consents)
    for (const key of [...peers.map((peer) => peer.key), 'workday.roundtable']) {
      await service.invokeCommand(key, 'run')
    }
    const issues = await service.panels.open('owner', 'quirky.issues', 'panel')
    expect(issues).not.toBeNull()
    const originalVerify = PluginContentVerifier.prototype.verify
    const verifications = new Map(peers.map(({ key }) => [key, Promise.withResolvers<void>()]))
    const started = new Map(peers.map(({ key }) => [key, Promise.withResolvers<void>()]))
    vi.spyOn(PluginContentVerifier.prototype, 'verify').mockImplementation(async function (
      this: PluginContentVerifier,
      plugin
    ) {
      await originalVerify.call(this, plugin)
      const verification = verifications.get(plugin.pluginKey)
      if (verification) {
        started.get(plugin.pluginKey)?.resolve()
        await verification.promise
      }
    })
    const invoking = peers.map(({ key }) => service.invokeCommand(key, 'run'))
    await Promise.all([...started.values()].map((gate) => gate.promise))
    await writeFile(
      join(roundtableRoot, 'quirky-plugin.json'),
      JSON.stringify(
        pluginManifestSchema.parse({
          ...roundtableManifest,
          capabilities: [{ kind: 'pullRequests:read' }]
        })
      )
    )
    const reconciling = Promise.withResolvers<void>()
    const releaseRefresh = Promise.withResolvers<void>()
    const reconcile = service.contentPacks.reconcile.bind(service.contentPacks)
    vi.spyOn(service.contentPacks, 'reconcile').mockImplementationOnce(async (...args) => {
      reconciling.resolve()
      await releaseRefresh.promise
      await reconcile(...args)
    })
    const refreshing = service.refresh()
    await reconciling.promise
    const rejected = invoking.map((invocation) =>
      expect(invocation).rejects.toThrow('no longer approved')
    )
    for (const gate of verifications.values()) {
      gate.resolve()
    }
    await Promise.all(rejected)
    releaseRefresh.resolve()
    await refreshing

    const entries = await buildPluginList(service, emptyPluginLockfile())
    for (const peer of peers) {
      expect(entries.find((entry) => entry.pluginKey === peer.key)).toMatchObject({
        status: 'running',
        needsReconsent: false
      })
      expect(service.activationError(peer.key)).toBeNull()
    }
    expect(entries.find((entry) => entry.pluginKey === 'workday.roundtable')).toMatchObject({
      status: 'pending',
      needsReconsent: true,
      capabilities: [expect.objectContaining({ kind: 'pullRequests:read' })]
    })
    expect(service.panels.isCurrent('owner', issues!.sessionToken)).toBe(true)
    expect(factory).toHaveBeenCalledTimes(4)
    expect(workers.slice(0, 3).every((worker) => worker.dispose.mock.calls.length === 0)).toBe(true)
  })

  it('retires only changed code and rotates panel authority even on rollback', async () => {
    const root = await pluginRoot()
    const peer = await pluginRoot({ ...manifest(), id: 'peer' })
    const peerKey = 'quirky-samples.peer'
    const workers: ReturnType<typeof testWorker>[] = []
    const factory = vi.fn<PluginWorkerFactory>(async () => {
      const worker = testWorker()
      workers.push(worker)
      return worker
    })
    const consents: Record<string, string> = {}
    const service = new PluginService({
      userDataPath: await mkdtemp(join(tmpdir(), 'quirky-data-')),
      hostVersion: '1.4.0',
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => [],
      getPluginConsents: () => consents,
      getDevPluginPaths: () => [root, peer],
      workerFactory: factory
    })
    roots.push(service.options.userDataPath)
    services.push(service)
    await writeFile(join(root, 'dep.js'), 'export default 1')
    await activate(service, consents)
    await service.invokeCommand(peerKey, 'run')
    const open = () => service.panels.open('owner', pluginKey, 'panel')
    const original = await open()
    const first = factory.mock.calls[0]![0]
    await service.refresh()
    expect(await open()).toEqual(original)
    await writeFile(join(root, 'panel.html'), '<h1>Updated</h1>')
    await service.refresh()
    expect((await open())?.html).toContain('Updated')
    expect(service.panels.isCurrent('owner', original!.sessionToken)).toBe(false)
    await writeFile(join(root, 'panel.html'), '<h1>Panel</h1>')
    await service.refresh()
    expect((await open())?.sessionToken).not.toBe(original!.sessionToken)
    await service.invokeCommand(pluginKey, 'run')
    expect(factory).toHaveBeenCalledTimes(2)

    for (const [file, code] of [
      ['worker.js', 'import value from "./dep.js"'],
      ['dep.js', 'export default 2']
    ] as const) {
      await writeFile(join(root, file), code)
      await service.refresh()
      await service.invokeCommand(pluginKey, 'run')
      await service.invokeCommand(peerKey, 'run')
    }
    expect(factory).toHaveBeenCalledTimes(4)
    expect(workers[0]!.dispose).toHaveBeenCalledOnce()
    expect(workers[1]!.dispose).not.toHaveBeenCalled()
    expect(workers[2]!.dispose).toHaveBeenCalledOnce()
    await expect(first.executeHostCall('storage.get', { key: 'x' })).resolves.toMatchObject({
      ok: false,
      code: 'unavailable'
    })
  })

  it('blocks every runtime surface until a saved override resolves a content conflict', async () => {
    const conflictingManifest = (id: string): PluginManifest =>
      pluginManifestSchema.parse({
        manifestVersion: 1,
        id,
        publisher: 'quirky-samples',
        name: id,
        version: '1.0.0',
        engines: { quirky: '>=1.0.0' },
        pluginApi: 1,
        main: 'worker.js',
        contributes: {
          panels: [{ id: 'panel', title: 'Panel', entry: 'panel.html' }],
          commands: [{ id: 'run', title: 'Run' }],
          keybindings: [{ command: 'run', key: 'Mod+Alt+T' }],
          events: [{ on: 'worktree.created' }]
        },
        capabilities: [{ kind: 'events:subscribe' }]
      })
    const firstManifest = conflictingManifest('first')
    const secondManifest = conflictingManifest('second')
    const firstRoot = await pluginRoot(firstManifest)
    const secondRoot = await pluginRoot(secondManifest)
    const consents: Record<string, string> = {}
    let keybindings: KeybindingOverrides = {}
    const factory = vi.fn<PluginWorkerFactory>(async () => testWorker())
    const service = new PluginService({
      userDataPath: firstRoot,
      hostVersion: '1.4.0',
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => [],
      getPluginConsents: () => consents,
      getDevPluginPaths: () => [firstRoot, secondRoot],
      getKeybindings: () => keybindings,
      workerFactory: factory
    })
    services.push(service)

    await approveFolders(service, consents)

    expect(service.activationError('quirky-samples.first')).toContain('conflicts')
    expect(service.getGrantedCapabilities('quirky-samples.first')).toBeNull()
    await expect(service.invokeCommand('quirky-samples.first', 'run')).rejects.toThrow(
      'not enabled'
    )
    await expect(service.panels.readEntry('quirky-samples.first', 'panel')).resolves.toBeNull()
    service.emitEvent('worktree.created', {
      worktreeId: 'worktree-1',
      path: '/repo',
      branch: 'feature'
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(factory).not.toHaveBeenCalled()

    keybindings = { 'plugin:quirky-samples.first/run': ['Mod+Shift+T'] }
    await service.reconcileActivationState()

    expect(service.activationError('quirky-samples.first')).toBeNull()
    await expect(service.panels.readEntry('quirky-samples.first', 'panel')).resolves.toMatchObject({
      html: expect.stringContaining('<h1>Panel</h1>')
    })
    await expect(service.invokeCommand('quirky-samples.first', 'run')).resolves.toBeNull()
    expect(factory).toHaveBeenCalledOnce()
  })

  it('rejects declarative aliases at the worker-command boundary without activating code', async () => {
    const aliasManifest = pluginManifestSchema.parse({
      manifestVersion: 1,
      id: 'demo',
      publisher: 'quirky-samples',
      name: 'Demo',
      version: '1.0.0',
      engines: { quirky: '>=1.0.0' },
      pluginApi: 1,
      contributes: {
        commands: [{ id: 'tasks', title: 'Tasks', action: 'view.tasks' }]
      },
      capabilities: []
    })
    const root = await pluginRoot(aliasManifest)
    const consents: Record<string, string> = {}
    const factory = vi.fn<PluginWorkerFactory>()
    const service = new PluginService({
      userDataPath: root,
      hostVersion: '1.4.0',
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => [],
      getPluginConsents: () => consents,
      getDevPluginPaths: () => [root],
      workerFactory: factory
    })
    services.push(service)

    await approveFolders(service, consents)

    await expect(service.invokeCommand(pluginKey, 'tasks')).rejects.toThrow(
      'is a built-in action alias'
    )
    expect(factory).not.toHaveBeenCalled()
  })

  it('denies every authority boundary immediately when the feature flag turns off', async () => {
    const root = await pluginRoot()
    const harness = createHarness(root)
    await activate(harness.service, harness.consents)
    const plugin = harness.service.findValidPlugin(pluginKey)!
    const opened = await harness.service.panels.open('renderer:1', pluginKey, 'panel')
    expect(opened).not.toBeNull()

    harness.setEnabled(false)

    expect(harness.service.activationState(plugin)).toBe('disabled')
    expect(harness.service.getGrantedCapabilities(pluginKey)).toBeNull()
    await expect(harness.service.invokeCommand(pluginKey, 'run')).rejects.toThrow('not enabled')
    await expect(harness.service.panels.readEntry(pluginKey, 'panel')).resolves.toBeNull()

    await harness.service.refresh()
    expect(harness.workers[0]!.dispose).toHaveBeenCalledOnce()
    harness.setEnabled(true)
    await harness.service.refresh()
    await expect(
      harness.service.panels.execute('renderer:1', {
        sessionToken: opened!.sessionToken,
        action: 'notifications.show',
        params: { title: 'stale' }
      })
    ).resolves.toMatchObject({ ok: false, error: 'invalid panel session' })
  })

  it('deactivates a worker when its plugin becomes disabled', async () => {
    const root = await pluginRoot()
    const harness = createHarness(root)
    await activate(harness.service, harness.consents)

    harness.setDisabled([pluginKey])
    await harness.service.refresh()

    expect(harness.workers[0]!.dispose).toHaveBeenCalledOnce()
    expect(harness.service.workerState(pluginKey).state).toBe('inactive')
  })

  it('deactivates a worker when changed capabilities make consent pending', async () => {
    const root = await pluginRoot()
    const harness = createHarness(root)
    await activate(harness.service, harness.consents)
    await writeFile(
      join(root, 'quirky-plugin.json'),
      JSON.stringify(manifest({ capabilities: [{ kind: 'storage' }] }))
    )

    await harness.service.refresh()

    expect(harness.workers[0]!.dispose).toHaveBeenCalledOnce()
    expect(harness.service.activationState(harness.service.findValidPlugin(pluginKey)!)).toBe(
      'pending'
    )
  })

  it('cancels the old generation when a worker spec changes without eager reactivation', async () => {
    const root = await pluginRoot()
    const harness = createHarness(root)
    await activate(harness.service, harness.consents)
    await writeFile(
      join(root, 'quirky-plugin.json'),
      JSON.stringify(manifest({ main: 'worker-v2.js' }))
    )

    await harness.service.refresh()

    expect(harness.workers[0]!.dispose).toHaveBeenCalledOnce()
    expect(harness.factory).toHaveBeenCalledTimes(1)
    await harness.service.invokeCommand(pluginKey, 'run')
    expect(harness.factory).toHaveBeenCalledTimes(2)
    expect(harness.factory.mock.calls[1]?.[0].mainEntry).toBe('worker-v2.js')
  })

  it('cannot reactivate the old revision while refresh awaits worker shutdown', async () => {
    const root = await pluginRoot()
    let finishOldDispose!: () => void
    const oldDispose = new Promise<void>((resolve) => {
      finishOldDispose = resolve
    })
    const workers: ReturnType<typeof testWorker>[] = []
    const factory = vi.fn<PluginWorkerFactory>(async () => {
      const handle = testWorker()
      if (workers.length === 0) {
        handle.dispose.mockImplementation(() => oldDispose)
      }
      workers.push(handle)
      return handle
    })
    const consents: Record<string, string> = {}
    const service = new PluginService({
      userDataPath: root,
      hostVersion: '1.4.0',
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => [],
      getPluginConsents: () => consents,
      getDevPluginPaths: () => [root],
      workerFactory: factory
    })
    services.push(service)
    await activate(service, consents)
    await writeFile(
      join(root, 'quirky-plugin.json'),
      JSON.stringify(manifest({ main: 'worker-v2.js' }))
    )

    const refreshing = service.refresh()
    await vi.waitFor(() => expect(workers[0]!.dispose).toHaveBeenCalledOnce())
    const invoking = service.invokeCommand(pluginKey, 'run')
    await vi.waitFor(() => expect(factory).toHaveBeenCalledTimes(2))
    expect(factory.mock.calls[1]?.[0].mainEntry).toBe('worker-v2.js')
    finishOldDispose()

    await expect(invoking).resolves.toBeNull()
    await refreshing
  })

  it('deactivates removed and replaced dev paths without eager activation', async () => {
    const firstRoot = await pluginRoot()
    const secondRoot = await pluginRoot()
    const harness = createHarness(firstRoot)
    await activate(harness.service, harness.consents)

    harness.setDevPaths([])
    await harness.service.refresh()
    expect(harness.workers[0]!.dispose).toHaveBeenCalledOnce()
    expect(harness.service.findValidPlugin(pluginKey)).toBeNull()

    harness.setDevPaths([secondRoot])
    await harness.service.refresh()
    expect(harness.factory).toHaveBeenCalledTimes(1)
    await expect(harness.service.invokeCommand(pluginKey, 'run')).rejects.toThrow('not enabled')
    await activate(harness.service, harness.consents)
    expect(harness.factory.mock.calls[1]?.[0].rootDir).toBe(secondRoot)
  })

  it('starts and stops housekeeping on feature-flag transitions', async () => {
    vi.useFakeTimers()
    const root = await pluginRoot()
    const harness = createHarness(root)
    await harness.service.initialize()
    expect(vi.getTimerCount()).toBe(1)

    harness.setEnabled(false)
    await harness.service.refresh()
    expect(vi.getTimerCount()).toBe(0)
    expect(harness.service.getDiscovered()).toEqual([])

    harness.setEnabled(true)
    await harness.service.refresh()
    expect(vi.getTimerCount()).toBe(1)
    expect(harness.factory).not.toHaveBeenCalled()
  })

  it('serializes activation reconciliation so the latest disabled state wins', async () => {
    const root = await pluginRoot()
    const harness = createHarness(root)
    await harness.service.initialize()

    const originalReconcile = harness.service.contentPacks.reconcile.bind(
      harness.service.contentPacks
    )
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let firstStarted!: () => void
    const firstStartedPromise = new Promise<void>((resolve) => {
      firstStarted = resolve
    })
    let activeReconciliations = 0
    let maximumConcurrentReconciliations = 0
    let callCount = 0
    const reconcile = vi
      .spyOn(harness.service.contentPacks, 'reconcile')
      .mockImplementation(async (...args) => {
        callCount += 1
        activeReconciliations += 1
        maximumConcurrentReconciliations = Math.max(
          maximumConcurrentReconciliations,
          activeReconciliations
        )
        try {
          if (callCount === 1) {
            firstStarted()
            await firstGate
          }
          await originalReconcile(...args)
        } finally {
          activeReconciliations -= 1
        }
      })

    const first = harness.service.reconcileActivationState()
    await firstStartedPromise
    harness.setDisabled([pluginKey])
    const second = harness.service.reconcileActivationState()
    let clientsReleased = false
    const clientsReady = harness.service.whenReady().then(() => {
      clientsReleased = true
    })

    await Promise.resolve()
    expect(reconcile).toHaveBeenCalledTimes(1)
    expect(clientsReleased).toBe(false)
    releaseFirst()
    await Promise.all([first, second, clientsReady])

    expect(maximumConcurrentReconciliations).toBe(1)
    expect(clientsReleased).toBe(true)
    expect(reconcile).toHaveBeenCalledTimes(2)
    expect(harness.service.activationState(harness.service.findValidPlugin(pluginKey)!)).toBe(
      'disabled'
    )
    expect(harness.service.workerState(pluginKey).state).toBe('inactive')
  })
})
