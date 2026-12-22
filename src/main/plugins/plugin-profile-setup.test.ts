import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPluginExtensionRegistry } from '../../shared/plugins/plugin-extension-registry'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { PluginContentVerifier } from './plugin-content-integrity'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { PluginProfileSetup } from './plugin-profile-setup'
import { PluginWorkerController } from './plugin-worker-controller'
import type { PluginWorkerFactory } from './plugin-worker-manager'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

// The script records its arguments, then exits as the profile's `exit` file says.
const script = `
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const [profile, action] = process.argv.slice(2)
appendFileSync(join(profile, 'runs'), action + '\\n')
const code = readFileSync(join(profile, 'exit'), 'utf8')
if (code === 'hang') setInterval(() => {}, 1000)
else process.exitCode = Number(code)
`

async function fixture(exit: string) {
  const root = await mkdtemp(join(tmpdir(), 'quirky-profile-setup-'))
  roots.push(root)
  await writeFile(join(root, 'setup.mjs'), script)
  await writeFile(join(root, 'exit'), exit)
  await writeFile(join(root, 'worker.mjs'), 'export default function activate() {}')
  const manifest = pluginManifestSchema.parse({
    manifestVersion: 1,
    id: 'demo',
    publisher: 'quirky-samples',
    name: 'Demo',
    version: '1.0.0',
    engines: { quirky: '>=1.0.0' },
    pluginApi: 2,
    main: 'worker.mjs',
    profileSetup: 'setup.mjs',
    requires: { profile: 1, 'profile.setup': 1, projects: 1, invocation: 1 },
    contributes: { panels: [], commands: [], events: [] },
    capabilities: [{ kind: 'profile:own' }, { kind: 'projects:read' }]
  })
  const plugin: ValidDiscoveredPlugin = {
    pluginKey: 'quirky-samples.demo',
    rootDir: root,
    manifest,
    consentFingerprint: 'sha256-current',
    contentHash: null,
    revision: 'first',
    isDev: true
  }
  const log = vi.fn()
  const setup = new PluginProfileSetup(root, () => log)
  const runs = () => readFile(join(root, 'runs'), 'utf8').catch(() => '')
  return { root, plugin, setup, log, runs }
}

describe('PluginProfileSetup', () => {
  it('shares one run between activations and remembers success per revision', async () => {
    const { plugin, setup, runs } = await fixture('0')

    await Promise.all([setup.run(plugin), setup.run(plugin)])
    await setup.run(plugin)
    expect(await runs()).toBe('auto\n')

    await setup.run({ ...plugin, revision: 'second' })
    expect(await runs()).toBe('auto\nauto\n')
  })

  it('logs a refusal without throwing and retries at the next activation', async () => {
    const { root, plugin, setup, log, runs } = await fixture('1')

    await expect(setup.run(plugin)).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledWith('error', 'profile setup exited with code 1')

    await writeFile(join(root, 'exit'), '0')
    await setup.run(plugin)
    expect(await runs()).toBe('auto\nauto\n')
  })

  it('kills a running setup on dispose', async () => {
    const { plugin, setup, runs } = await fixture('hang')

    const run = setup.run(plugin)
    await vi.waitFor(async () => expect(await runs()).toBe('auto\n'))
    await setup.dispose()

    await expect(run).resolves.toBeUndefined()
  })
})

describe('PluginWorkerController profile setup', () => {
  it('runs before the worker, never blocks it, and waits for the next activation to retry', async () => {
    const { root, plugin, runs } = await fixture('1')
    const runsAtStart: string[] = []
    const factory = vi.fn<PluginWorkerFactory>(async () => {
      runsAtStart.push(await runs())
      return {
        commands: [],
        invokeCommand: vi.fn(),
        deliverEvent: vi.fn(),
        lastActivityAt: () => Date.now(),
        inFlightCount: () => 0,
        dispose: vi.fn(async () => undefined),
        kill: vi.fn(),
        onExit: vi.fn()
      }
    })
    const controller = new PluginWorkerController({
      entryPath: '/host-entry.js',
      profileDirectory: root,
      workerFactory: factory,
      registry: createPluginExtensionRegistry(),
      contentVerifier: new PluginContentVerifier(),
      capabilities: () => [],
      isCurrentApproved: () => true,
      invokeCommand: vi.fn(),
      executeHostCall: vi.fn(),
      log: () => vi.fn(),
      onStateChanged: vi.fn(),
      onWorkerGone: vi.fn()
    })

    await controller.ensure(plugin)
    await controller.ensure(plugin)
    expect(runsAtStart).toEqual(['auto\n'])
    expect(await runs()).toBe('auto\n')

    await controller.deactivate(plugin.pluginKey)
    await controller.ensure(plugin)
    expect(runsAtStart).toEqual(['auto\n', 'auto\nauto\n'])
    await controller.dispose()
  })
})
