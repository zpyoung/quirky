import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { hashPluginTree } from './plugin-content-hash'
import { managePlugin } from './plugin-management'
import { pluginStorageRoot } from './plugin-storage-store'
import { PluginService } from './plugin-service'
import type { PluginWorkerFactory } from './plugin-worker-manager'

const pluginKey = 'lab.history'
const manifest = {
  manifestVersion: 1,
  pluginApi: 2,
  publisher: 'lab',
  id: 'history',
  name: 'History',
  version: '1.0.0',
  engines: { quirky: '>=1.0.0' },
  main: 'worker.mjs',
  requires: { commands: 1 },
  capabilities: [{ kind: 'panel:invoke' }],
  contributes: {
    commands: [{ id: 'run', title: 'Run' }],
    panels: [{ id: 'home', title: 'Home', entry: 'home.html' }],
    panelCommands: [{ id: 'run', access: 'read' }]
  }
}

async function publish(root: string, code: string, html = '<p>Home</p>') {
  const stage = await mkdtemp(join(root, 'stage-'))
  await writeFile(join(stage, 'quirky-plugin.json'), JSON.stringify(manifest))
  await writeFile(join(stage, 'worker.mjs'), code)
  await writeFile(join(stage, 'home.html'), html)
  const tree = await hashPluginTree(stage)
  if (!tree.ok) {
    throw new Error(tree.error)
  }
  await mkdir(join(root, '.quirky', 'builds'), { recursive: true })
  await rename(stage, join(root, '.quirky', 'builds', tree.hash))
  await writeFile(
    join(root, '.quirky', 'ready.json'),
    JSON.stringify({ format: 1, pluginKey, hash: tree.hash })
  )
  return tree.hash
}

it('uses the plugin system setting for API 2 discovery and management', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'plugin-toggle-')))
  const root = join(base, 'project')
  let enabled = false
  const service = new PluginService({
    userDataPath: join(base, 'profile'),
    hostVersion: '1.4.0',
    getDisabledPlugins: () => [],
    getPluginConsents: () => ({}),
    isPluginSystemEnabled: () => enabled,
    getDevPluginPaths: () => [root]
  })
  try {
    await mkdir(root)
    await publish(root, 'export default {prepare(){}}')
    await service.initialize()
    expect(service.getDiscovered()).toEqual([])
    await expect(
      managePlugin(service, {
        action: 'preview',
        source: { kind: 'folder', path: root }
      })
    ).rejects.toThrow('Enable the plugin system')

    enabled = true
    await service.refresh()
    const plugin = service.findValidPlugin(pluginKey)!
    expect(plugin.manifest.pluginApi).toBe(2)
    expect(service.activationState(plugin)).toBe('pending')

    enabled = false
    expect(service.activationState(plugin)).toBe('disabled')
    await service.refresh()
    expect(service.getDiscovered()).toEqual([])
  } finally {
    await service.dispose()
    await rm(base, { recursive: true, force: true })
  }
})

it('keeps serving the verified worker during preparation, drops superseded starts and rejects malformed successors', async () => {
  const base = await mkdtemp(join(tmpdir(), 'plugin-switch-'))
  const root = join(base, 'project')
  await mkdir(root)
  const consents: Record<string, string> = {}
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const revoking = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const disposed: string[] = []
  const factory = vi.fn<PluginWorkerFactory>(async ({ rootDir, mainEntry, executeHostCall }) => {
    const code = await readFile(join(rootDir, mainEntry), 'utf8')
    if (code === 'B') {
      expect(await executeHostCall('storage.get', { key: 'secret' })).toMatchObject({ ok: false })
      started.resolve()
      await release.promise
    }
    if (code === 'D') {
      revoking.resolve()
      await resume.promise
      expect(await executeHostCall('storage.get', { key: 'secret' })).toMatchObject({ ok: false })
    }
    if (code === 'broken') {
      throw new Error('invalid export')
    }
    return {
      commands: ['run'],
      invokeCommand: async () => code,
      deliverEvent: vi.fn(),
      lastActivityAt: Date.now,
      inFlightCount: () => 0,
      dispose: async () => {
        disposed.push(code)
      },
      kill: vi.fn(),
      onExit: vi.fn()
    }
  })
  const service = new PluginService({
    userDataPath: join(base, 'profile'),
    hostVersion: '1.4.0',
    getDisabledPlugins: () => [],
    getPluginConsents: () => consents,
    isPluginSystemEnabled: () => true,
    getDevPluginPaths: () => [root],
    workerFactory: factory
  })
  const invoke = () => service.invokeCommand(pluginKey, 'run')
  try {
    await publish(root, 'A')
    await service.initialize()
    const initial = service.findValidPlugin(pluginKey)!
    expect(initial.rootDir.startsWith(service.options.userDataPath)).toBe(true)
    consents[pluginKey] = initial.consentFingerprint
    await expect(invoke()).rejects.toThrow('not enabled')
    expect(factory).not.toHaveBeenCalled()
    consents[initial.grantKey!] = initial.consentFingerprint
    await service.reconcileActivationState()
    expect(await invoke()).toBe('A')
    const panel = await service.panels.open('owner', pluginKey, 'home')
    await publish(root, 'A', '<p>New panel</p>')
    await service.refresh()
    expect(service.panels.isCurrent('owner', panel!.sessionToken)).toBe(false)
    expect((await service.panels.open('owner', pluginKey, 'home'))?.html).toContain('New panel')
    expect(await invoke()).toBe('A')
    expect(factory).toHaveBeenCalledTimes(1)
    await publish(root, 'B')
    const pending = service.refresh()
    await started.promise
    await service.whenReady('invocation')
    expect(await invoke()).toBe('A')
    const revision = await publish(root, 'C')
    const latest = service.refresh()
    release.resolve()
    await Promise.all([pending, latest])
    expect(await invoke()).toBe('C')
    const current = service.findValidPlugin(pluginKey)!
    const activeFile = join(current.rootDir, '..', 'active.json')
    const active = JSON.parse(await readFile(activeFile, 'utf8'))
    expect(active).toMatchObject({
      pluginKey,
      active: current.revision,
      generation: current.generation,
      range: { min: 1, max: 1, write: 1 }
    })
    expect(disposed.sort()).toEqual(['A', 'B'])
    await service.refresh()
    expect(factory).toHaveBeenCalledTimes(3)
    const currentGeneration = service.findValidPlugin(pluginKey)!.generation!
    const rollback = {
      action: 'rollback',
      pluginKey,
      expectedGeneration: initial.generation!
    } as const
    expect(await managePlugin(service, rollback)).toMatchObject({
      conflict: true,
      generation: currentGeneration
    })
    await managePlugin(service, { ...rollback, expectedGeneration: currentGeneration })
    expect(await invoke()).toBe('A')
    const restored = service.findValidPlugin(pluginKey)!
    expect(restored.paused).toBe(true)
    expect(restored.generation).not.toBe(initial.generation)
    await service.refresh()
    expect(await invoke()).toBe('A')
    await managePlugin(service, {
      action: 'resume',
      pluginKey,
      expectedGeneration: restored.generation!
    })
    expect(await invoke()).toBe('C')
    const broken = await publish(root, 'broken')
    await service.refresh()
    expect(service.findValidPlugin(pluginKey)).toMatchObject({ revision, failedRevision: broken })
    expect(await invoke()).toBe('C')
    expect(JSON.parse(await readFile(activeFile, 'utf8')).active).toBe(revision)
    await writeFile(
      join(root, '.quirky', 'ready.json'),
      JSON.stringify({ format: 1, pluginKey, hash: '../C' })
    )
    await service.refresh()
    expect(await invoke()).toBe('C')
    expect(factory).toHaveBeenCalledTimes(6)
    await writeFile(
      join(root, '.quirky', 'ready.json'),
      JSON.stringify({ format: 1, pluginKey, hash: broken })
    )
    await service.dispose()
    const restarted = new PluginService(service.options)
    try {
      await restarted.initialize()
      expect(restarted.findValidPlugin(pluginKey)).toMatchObject({
        revision,
        failedRevision: broken
      })
      expect(await restarted.invokeCommand(pluginKey, 'run')).toBe('C')
      const panel = await restarted.panels.open('owner', pluginKey, 'home')
      await publish(root, 'D')
      const preparing = restarted.refresh()
      await revoking.promise
      delete consents[initial.grantKey!]
      const revoked = restarted.reconcileActivationState()
      resume.resolve()
      await Promise.all([preparing, revoked])
      expect(restarted.panels.isCurrent('owner', panel!.sessionToken)).toBe(false)
      expect(restarted.findValidPlugin(pluginKey)?.revision).toBe(revision)
      expect(JSON.parse(await readFile(activeFile, 'utf8')).active).toBe(revision)
      const logs = restarted
        .getLogs(pluginKey)
        .map(({ line }) => line)
        .join(' ')
      expect(logs).toContain('stale_generation')
      expect(logs).not.toContain(base)
      await expect(restarted.invokeCommand(pluginKey, 'run')).rejects.toThrow('not enabled')
    } finally {
      resume.resolve()
      await restarted.dispose()
    }
  } finally {
    release.resolve()
    await service.dispose()
    await rm(base, { recursive: true, force: true })
  }
})

it('suspends a missing shadow and requires unlink before another folder can take its place', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'plugin-shadow-')))
  const first = join(base, 'one')
  const second = join(base, 'two')
  const consents: Record<string, string> = {}
  let paths: string[] = []
  const service = new PluginService({
    userDataPath: join(base, 'profile'),
    hostVersion: '1.4.0',
    getDisabledPlugins: () => [],
    getPluginConsents: () => consents,
    isPluginSystemEnabled: () => true,
    getDevPluginPaths: () => paths,
    setDevPluginPaths: (next) => {
      paths = next
    }
  })
  try {
    await mkdir(first)
    await mkdir(second)
    const hash = await publish(first, 'export default {prepare(){}}')
    await publish(second, 'export default {prepare(){}}')
    await service.initialize()
    await managePlugin(service, {
      action: 'apply',
      source: { kind: 'folder', path: first },
      pluginKey,
      hash,
      expectedGeneration: null
    })
    const installed = service.findValidPlugin(pluginKey)!
    consents[pluginKey] = installed.consentFingerprint
    await service.reconcileActivationState()
    const link = (path: string) =>
      managePlugin(service, {
        action: 'link',
        path,
        hash,
        pluginKey,
        expectedGeneration: service.findValidPlugin(pluginKey)?.generation ?? null
      })
    await link(first)
    const linked = service.findValidPlugin(pluginKey)!
    expect(linked.isDev).toBe(true)
    expect(service.activationState(linked)).not.toBe('approved')
    expect(pluginStorageRoot(base, installed)).not.toBe(pluginStorageRoot(base, linked))
    consents[linked.grantKey!] = linked.consentFingerprint
    await service.reconcileActivationState()
    await expect(link(second)).rejects.toThrow('Unlink')
    await rename(first, join(base, 'moved'))
    await service.refresh()
    expect(service.findValidPlugin(pluginKey)).toBeNull()
    await expect(link(second)).rejects.toThrow('Unlink')
    await managePlugin(service, { action: 'unlink', pluginKey, expectedGeneration: null })
    const restored = service.findValidPlugin(pluginKey)!
    expect(restored.isDev).toBe(false)
    expect(service.activationState(restored)).toBe('approved')
    await link(second)
    const another = service.findValidPlugin(pluginKey)!
    expect(service.activationState(another)).not.toBe('approved')
    expect(pluginStorageRoot(base, another)).not.toBe(pluginStorageRoot(base, linked))
  } finally {
    await service.dispose()
    await rm(base, { recursive: true, force: true })
  }
})

it('binds an unbuilt template to its first approved identity across restarts', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'plugin-template-')))
  const path = join(base, 'checkout')
  const source = { kind: 'folder' as const, path }
  let paths: string[] = []
  const open = () =>
    new PluginService({
      userDataPath: join(base, 'profile'),
      hostVersion: '1.4.0',
      getDisabledPlugins: () => [],
      getPluginConsents: () => ({}),
      isPluginSystemEnabled: () => true,
      getDevPluginPaths: () => paths,
      setDevPluginPaths: (next) => {
        paths = next
      }
    })
  let service = open()
  try {
    await mkdir(path)
    await writeFile(
      join(path, 'quirky-plugin.json'),
      JSON.stringify({ ...manifest, engines: { quirky: '>=__FIRST_V2_HOST__' } })
    )
    await service.initialize()
    const preview = await managePlugin(service, { action: 'preview', source })
    expect(preview).toMatchObject({ pluginKey, awaitingBuild: true })
    await managePlugin(service, {
      action: 'link',
      path,
      pluginKey,
      hash: preview.hash!,
      expectedGeneration: null
    })
    expect(service.findValidPlugin(pluginKey)).toBeNull()
    await service.dispose()
    service = open()
    const hash = await publish(path, 'export default {prepare(){}}')
    const marker = join(path, '.quirky', 'ready.json')
    await writeFile(marker, JSON.stringify({ format: 1, pluginKey: 'other.example', hash }))
    await service.initialize()
    expect(service.getDiscovered()).toMatchObject([
      { pluginKey, error: 'linked plugin identity changed' }
    ])
    await writeFile(marker, JSON.stringify({ format: 1, pluginKey, hash }))
    await service.refresh()
    const candidate = service.findValidPlugin(pluginKey)!
    expect(candidate.revision).toBe(hash)
    expect(service.activationState(candidate)).not.toBe('approved')
  } finally {
    await service.dispose()
    await rm(base, { recursive: true, force: true })
  }
})
