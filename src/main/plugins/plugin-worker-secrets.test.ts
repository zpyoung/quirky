import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'

vi.mock('../../shared/secret-store', () => ({
  hasSecretStore: () => true,
  getSecretStore: () => ({
    describeProtectionGap: () => null,
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(Buffer.from(value).toString('base64')),
    decryptString: (value: Buffer) => Buffer.from(value.toString(), 'base64').toString()
  })
}))

import { hashPluginTree } from './plugin-content-hash'
import { isInvalidDiscoveredPlugin } from './plugin-discovery'
import { managePlugin } from './plugin-management'
import { PluginResourceViews } from './plugin-resource-views'
import { PluginService } from './plugin-service'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function publishPlugin(withSecrets: boolean): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'quirky-worker-secrets-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const stage = join(root, 'stage')
  await mkdir(stage)
  await writeFile(
    join(stage, 'quirky-plugin.json'),
    JSON.stringify({
      manifestVersion: 1,
      pluginApi: 2,
      publisher: 'acme',
      id: 'demo',
      name: 'Demo',
      version: '1.0.0',
      engines: { quirky: '>=1.0.0' },
      main: 'worker.mjs',
      requires: withSecrets ? { commands: 1, secrets: 1 } : { commands: 1 },
      capabilities: withSecrets ? [{ kind: 'secrets' }] : [],
      contributes: { commands: [{ id: 'run', title: 'Run' }] }
    })
  )
  await writeFile(join(stage, 'worker.mjs'), 'export default {}')
  const tree = await hashPluginTree(stage)
  if (!tree.ok) {
    throw new Error(tree.error)
  }
  await mkdir(join(root, '.quirky', 'builds'), { recursive: true })
  await rename(stage, join(root, '.quirky', 'builds', tree.hash))
  await writeFile(
    join(root, '.quirky', 'ready.json'),
    JSON.stringify({ format: 1, pluginKey: 'acme.demo', hash: tree.hash })
  )
  return root
}

async function startService(root: string, projectId: string, disabled: string[] = []) {
  const consents: Record<string, string> = {}
  const service = new PluginService({
    userDataPath: root,
    hostVersion: '1.4.0',
    projectId,
    isPluginSystemEnabled: () => true,
    getDisabledPlugins: () => disabled,
    getPluginConsents: () => consents,
    getDevPluginPaths: () => [root]
  })
  cleanups.push(() => service.dispose())
  service.setRuntimeDelegate({
    resolveActiveWorktreeContext: async () => null,
    listTerminals: async () => ({ terminals: [] }),
    sendTerminal: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false })
  })
  await service.initialize()
  for (const plugin of service.getDiscovered()) {
    if (isInvalidDiscoveredPlugin(plugin) || !plugin.grantKey) {
      throw new Error(`Expected a valid plugin: ${JSON.stringify(plugin)}`)
    }
    consents[plugin.grantKey] = plugin.consentFingerprint
  }
  return service
}

async function start(root: string, projectId: string) {
  const service = await startService(root, projectId)
  return (method: string, params: unknown) =>
    service.executeHostCall('acme.demo', method, params, { viaPanel: false })
}

async function deletePluginData(root: string) {
  const service = await startService(root, 'shop', ['acme.demo'])
  const plugin = service.findValidPlugin('acme.demo')
  if (!plugin?.revision) {
    throw new Error('Expected the plugin')
  }
  // Project records live in a database worker that only a built app has.
  vi.spyOn(service.workflows, 'purge').mockResolvedValue()
  await managePlugin(service, {
    action: 'purge',
    pluginKey: 'acme.demo',
    expectedGeneration: null,
    confirm: true,
    fingerprint: plugin.consentFingerprint,
    revision: plugin.revision
  })
}

const sealedFiles = async (root: string) =>
  (await readdir(root, { recursive: true })).filter((path) => path.endsWith('secrets.json.enc'))

it('seals an API 2 worker’s secret, keeps it when its projects change, deletes it with the plugin data and needs the contract', async () => {
  const root = await publishPlugin(true)
  const secret = { key: 'token', value: 'plain-text-token' }
  expect(await (await start(root, 'shop'))('secrets.set', secret)).toMatchObject({ ok: true })
  const [vault] = await sealedFiles(root)
  expect(await readFile(join(root, vault ?? 'missing'), 'utf8')).not.toContain('plain-text-token')

  const withMoreProjects = await start(root, 'shop and warehouse')
  expect(await withMoreProjects('secrets.get', { key: 'token' })).toMatchObject({
    ok: true,
    value: { value: 'plain-text-token' }
  })

  await deletePluginData(root)
  expect(await sealedFiles(root)).toEqual([])

  const withoutContract = await start(await publishPlugin(false), 'shop')
  expect(await withoutContract('secrets.set', secret)).toMatchObject({
    ok: false,
    code: 'capability_denied'
  })
})

it('deletes a plugin’s data also when the saved views of all plugins can’t be read', async () => {
  const root = await publishPlugin(true)
  await (
    await start(root, 'shop')
  )('secrets.set', { key: 'token', value: 'plain-text-token' })
  expect(await sealedFiles(root)).toHaveLength(1)
  const read = vi
    .spyOn(PluginResourceViews.prototype, 'forget')
    .mockRejectedValue(new Error('storage_unavailable'))
  onTestFinished(() => read.mockRestore())

  await expect(deletePluginData(root)).rejects.toThrow('storage_unavailable')
  expect(await sealedFiles(root)).toEqual([])
})
