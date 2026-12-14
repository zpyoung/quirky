import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { testState, closeTestStores, createStore } from '../persistence-test-harness'
import { eraseRpcMethods, type RpcContext } from '../runtime/rpc/core'
import { PLUGIN_METHODS } from '../runtime/rpc/methods/plugins'
import { startQuirkydPlugins } from './quirkyd-plugins'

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
  const runtime = {} as RpcContext['runtime']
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
