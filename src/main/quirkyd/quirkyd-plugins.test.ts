import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { testState, closeTestStores, createStore } from '../persistence-test-harness'
import { eraseRpcMethods, type RpcContext } from '../runtime/rpc/core'
import { PLUGIN_METHODS } from '../runtime/rpc/methods/plugins'
import { startQuirkydPlugins } from './quirkyd-plugins'
import { hashPluginTree } from '../plugins/plugin-content-hash'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))

it('serves the profile plugin catalog, revokes it on global disable and unbinds RPC on shutdown', async ({
  onTestFinished
}) => {
  testState.dir = mkdtempSync(join(tmpdir(), 'quirkyd-plugins-'))
  onTestFinished(async () => {
    await closeTestStores()
    rmSync(testState.dir, { force: true, recursive: true })
  })
  const store = createStore()
  const root = mkdtempSync(join(testState.dir, 'author-'))
  writeFileSync(
    join(root, 'quirky-plugin.json'),
    JSON.stringify({
      pluginApi: 1,
      manifestVersion: 1,
      id: 'notebook',
      publisher: 'lab',
      version: '1.0.0',
      name: 'Notebook',
      engines: { quirky: '>=1.0.0' },
      main: 'worker.js',
      capabilities: [],
      contributes: { commands: [{ id: 'open', title: 'Open a note' }] }
    })
  )
  writeFileSync(join(root, 'worker.js'), 'throw new Error("catalog must not run a worker")')
  store.updateSettings({ pluginSystemEnabled: true, devPluginPaths: [root] })
  const catalog = eraseRpcMethods(PLUGIN_METHODS).find((m) => m.name === 'plugins.list')
  if (!catalog || 'stream' in catalog) {
    throw new Error('Missing catalog route')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: catalog reads never consult the workspace or call the runtime delegate.
  const runtime = { declarePluginApprovalsHeadless: () => {} } as RpcContext['runtime']
  const list = () => catalog.handler(null, { runtime })
  const stop = startQuirkydPlugins(store, runtime, testState.dir, '2.0.0')
  try {
    await expect(list()).resolves.toMatchObject([{ pluginKey: 'lab.notebook', name: 'Notebook' }])
    store.updateSettings({ pluginSystemEnabled: false }, { notifyListeners: true })
    await expect(list()).resolves.toEqual([])
  } finally {
    await stop()
  }
  await expect(list()).rejects.toThrow('Plugin service is not available')
})

it('lists, approves and stores a linked plugin agent without base consent', async ({
  onTestFinished
}) => {
  testState.dir = mkdtempSync(join(tmpdir(), 'quirkyd-plugins-'))
  onTestFinished(async () => {
    await closeTestStores()
    rmSync(testState.dir, { force: true, recursive: true })
  })
  const store = createStore()
  const root = mkdtempSync(join(testState.dir, 'author-'))
  writeFileSync(
    join(root, 'quirky-plugin.json'),
    JSON.stringify({
      pluginApi: 2,
      manifestVersion: 1,
      id: 'pibolt',
      publisher: 'lab',
      version: '1.0.0',
      name: 'Pi-Bolt',
      engines: { quirky: '>=1.0.0' },
      requires: { agentHarness: 1 },
      capabilities: [{ kind: 'agentHarness:run' }],
      contributes: {
        agentHarnesses: [
          {
            id: 'pi-bolt',
            title: 'Pi-Bolt',
            driver: 'pi-rpc',
            command: './run',
            args: [],
            version: { label: 'Pi-Bolt', supported: '>=1.5.0' }
          }
        ]
      }
    })
  )
  writeFileSync(join(root, 'run'), '#!/bin/sh\n', { mode: 0o755 })
  store.updateSettings({ pluginSystemEnabled: true, devPluginPaths: [root] })
  const route = (name: string) => {
    const method = eraseRpcMethods(PLUGIN_METHODS).find((m) => m.name === name)
    if (!method || 'stream' in method) {
      throw new Error(`Missing ${name}`)
    }
    return method
  }
  const context: RpcContext = {
    runtime: new QuirkyRuntimeService(store),
    caller: { kind: 'local-cli' }
  }
  const stop = startQuirkydPlugins(store, context.runtime, testState.dir, '2.0.0')
  try {
    await expect(route('plugins.list').handler(null, context)).resolves.toMatchObject([
      { pluginKey: 'lab.pibolt', status: 'idle', needsReconsent: false }
    ])
    const rows = await route('plugins.approvals').handler(undefined, context)
    expect(rows).toMatchObject([{ state: 'pending', subject: { kind: 'agent', id: 'pi-bolt' } }])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the assertion above fixes the shape read here.
    const [row] = rows as { fingerprint: string; subject: unknown }[]
    await route('plugins.decideApproval').handler(
      {
        pluginKey: 'lab.pibolt',
        subject: row.subject,
        reviewedFingerprint: row.fingerprint,
        decision: 'approve'
      },
      context
    )
    const stored = Object.values(store.getSettings().pluginApprovals)
    expect(stored).toMatchObject([{ 'agent:pi-bolt': { decision: 'approved' } }])
    await expect(route('plugins.approvals').handler(undefined, context)).resolves.toMatchObject([
      { state: 'approved' }
    ])
  } finally {
    await stop()
  }
})

async function writeBundledArchive(directory: string): Promise<string> {
  const plugin = mkdtempSync(join(directory, 'bundled-'))
  const manifest = JSON.stringify({
    pluginApi: 1,
    manifestVersion: 1,
    id: 'issues',
    publisher: 'quirky',
    version: '1.0.0',
    name: 'Issues',
    engines: { quirky: '>=2.0.0' },
    main: 'worker.js',
    capabilities: [],
    contributes: { commands: [{ id: 'open', title: 'Open Issues' }] }
  })
  const worker = 'throw new Error("installing must not run a worker")'
  writeFileSync(join(plugin, 'quirky-plugin.json'), manifest)
  writeFileSync(join(plugin, 'worker.js'), worker)
  const tree = await hashPluginTree(plugin)
  if (!tree.ok) {
    throw new Error(tree.error)
  }
  const index = JSON.stringify({
    version: 1,
    plugins: [{ pluginKey: 'quirky.issues', path: 'quirky.issues', contentHash: tree.hash }]
  })
  const files = Object.entries({
    'bundled-plugins.json': index,
    'quirky.issues/quirky-plugin.json': manifest,
    'quirky.issues/worker.js': worker
  }).map(([path, content]) => ({ path, base64: Buffer.from(content).toString('base64') }))
  const archive = join(directory, 'quirkyd-bundled-plugins.json')
  writeFileSync(archive, JSON.stringify({ version: 1, files }))
  return archive
}

it('turns plugins on for a host with no window and installs Issues without approving it', async ({
  onTestFinished
}) => {
  testState.dir = mkdtempSync(join(tmpdir(), 'quirkyd-plugins-'))
  onTestFinished(async () => {
    await closeTestStores()
    rmSync(testState.dir, { force: true, recursive: true })
  })
  const store = createStore()
  const archive = await writeBundledArchive(testState.dir)
  const route = (name: string) => {
    const method = eraseRpcMethods(PLUGIN_METHODS).find((m) => m.name === name)
    if (!method || 'stream' in method) {
      throw new Error(`Missing ${name}`)
    }
    return method
  }
  const context: RpcContext = {
    runtime: new QuirkyRuntimeService(store),
    caller: { kind: 'local-cli' }
  }
  const stop = startQuirkydPlugins(store, context.runtime, testState.dir, '2.0.0', archive)
  try {
    await expect(route('plugins.list').handler(null, context)).resolves.toEqual([])
    await expect(route('plugins.system').handler({ turnOn: true }, context)).resolves.toEqual({
      enabled: true,
      headless: true,
      errors: []
    })
    await expect(route('plugins.list').handler(null, context)).resolves.toMatchObject([
      { pluginKey: 'quirky.issues', bundled: true, status: 'pending' }
    ])
    expect(store.getSettings().pluginConsents).toEqual({})
  } finally {
    await stop()
  }
})

it('starts and logs why when the packaged plugin set cannot be installed', async ({
  onTestFinished
}) => {
  testState.dir = mkdtempSync(join(tmpdir(), 'quirkyd-plugins-'))
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  onTestFinished(async () => {
    warn.mockRestore()
    await closeTestStores()
    rmSync(testState.dir, { force: true, recursive: true })
  })
  const store = createStore()
  store.updateSettings({ pluginSystemEnabled: true })
  const missing = join(testState.dir, 'absent.json')
  const runtime = new QuirkyRuntimeService(store)
  const stop = startQuirkydPlugins(store, runtime, testState.dir, '2.0.0', missing)
  await stop()
  expect(warn).toHaveBeenCalledWith(
    '[plugins] failed to bootstrap bundled plugins:',
    expect.objectContaining({ code: 'ENOENT' })
  )
})
