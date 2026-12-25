import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUILD_RESOURCE_DECLARATION } from '../../packages/plugin-sdk/live-resources-fixtures'
import {
  createPluginExtensionRegistry,
  PLUGIN_COMMAND_EXTENSION_POINT,
  type PluginExtensionRegistry
} from '../../shared/plugins/plugin-extension-registry'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import type { PluginContentVerifier } from './plugin-content-integrity'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginWorkerHandle } from './plugin-host-process'
import { PluginWorkerController } from './plugin-worker-controller'
import type { PluginWorkerFactory } from './plugin-worker-manager'
import { PluginLogBuffer } from './plugin-log-buffer'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function plugin(): Promise<ValidDiscoveredPlugin> {
  const rootDir = await mkdtemp(join(tmpdir(), 'quirky-plugin-worker-controller-'))
  roots.push(rootDir)
  await writeFile(join(rootDir, 'main.mjs'), 'export default function activate() {}')
  return {
    pluginKey: 'quirky-samples.demo',
    rootDir,
    manifest: pluginManifestSchema.parse({
      manifestVersion: 1,
      id: 'demo',
      publisher: 'quirky-samples',
      name: 'Demo',
      version: '1.0.0',
      engines: { quirky: '>=1.0.0' },
      pluginApi: 1,
      main: 'main.mjs',
      contributes: {
        panels: [],
        commands: [{ id: 'run', title: 'Run' }],
        events: []
      },
      capabilities: []
    }),
    consentFingerprint: 'sha256-current',
    contentHash: null,
    isDev: true
  }
}

function worker(commands: string[]): PluginWorkerHandle & { dispose: ReturnType<typeof vi.fn> } {
  return {
    commands,
    invokeCommand: vi.fn(async () => null),
    deliverEvent: vi.fn(),
    lastActivityAt: () => Date.now(),
    inFlightCount: () => 0,
    dispose: vi.fn(async () => undefined),
    kill: vi.fn(),
    onExit: vi.fn()
  }
}

function controller(options: {
  factory: PluginWorkerFactory
  verify: () => Promise<void>
  isApproved: () => boolean
  logs?: PluginLogBuffer
  registry?: PluginExtensionRegistry
  onStateChanged?: (pluginKey: string) => void
}): PluginWorkerController {
  return new PluginWorkerController({
    entryPath: '/host-entry.js',
    profileDirectory: '/profile',
    workerFactory: options.factory,
    registry: options.registry ?? createPluginExtensionRegistry(),
    contentVerifier: { verify: options.verify } as unknown as PluginContentVerifier,
    capabilities: () => (options.isApproved() ? [] : null),
    isCurrentApproved: () => options.isApproved(),
    invokeCommand: vi.fn(async () => null),
    executeHostCall: vi.fn(async () => ({ ok: true as const, value: null })),
    log: (key) => options.logs?.capture(key) ?? vi.fn(),
    onStateChanged: options.onStateChanged ?? vi.fn(),
    onWorkerGone: vi.fn()
  })
}

describe('PluginWorkerController activation authority', () => {
  it('does not recreate logs or start a revision after uninstall overtakes deactivation', async () => {
    const subjectPlugin = await plugin()
    const logs = new PluginLogBuffer()
    const capture = vi.spyOn(logs, 'capture')
    let approved = true
    let finishStop!: () => void
    const stopped = new Promise<void>((resolve) => {
      finishStop = resolve
    })
    const oldWorker = worker(['run'])
    oldWorker.dispose.mockImplementation(() => stopped)
    const factory = vi.fn<PluginWorkerFactory>().mockResolvedValue(oldWorker)
    const subject = controller({
      factory,
      verify: async () => undefined,
      isApproved: () => approved,
      logs
    })
    await subject.ensure(subjectPlugin)
    logs.append(subjectPlugin.pluginKey, 'info', 'old installation')
    const newRevision = {
      ...subjectPlugin,
      manifest: { ...subjectPlugin.manifest, version: '2.0.0' }
    }
    const staleActivation = subject.ensure(newRevision)
    await vi.waitFor(() => expect(oldWorker.dispose).toHaveBeenCalledOnce())
    approved = false
    await subject.deactivate(subjectPlugin.pluginKey)
    logs.clear(subjectPlugin.pluginKey)
    const capturesBeforeStop = capture.mock.calls.length
    finishStop()

    await expect(staleActivation).rejects.toThrow('no longer approved')
    expect(factory).toHaveBeenCalledOnce()
    expect(capture).toHaveBeenCalledTimes(capturesBeforeStop)
    expect(logs.get(subjectPlugin.pluginKey)).toEqual([])
    await subject.dispose()
  })

  it('does not start code after approval is revoked during integrity verification', async () => {
    const subjectPlugin = await plugin()
    let approved = true
    let finishVerification!: () => void
    const verification = new Promise<void>((resolve) => {
      finishVerification = resolve
    })
    const factory = vi.fn<PluginWorkerFactory>()
    const subject = controller({ factory, verify: () => verification, isApproved: () => approved })

    const activation = subject.ensure(subjectPlugin)
    approved = false
    finishVerification()

    await expect(activation).rejects.toThrow('no longer approved')
    expect(factory).not.toHaveBeenCalled()
    await subject.dispose()
  })

  it('does not latch a temporary refresh authority gate as a worker failure', async () => {
    const subjectPlugin = await plugin()
    let approved = true
    const verification = Promise.withResolvers<void>()
    const verify = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const handle = worker(['run'])
    const factory = vi.fn<PluginWorkerFactory>().mockResolvedValue(handle)
    const onStateChanged = vi.fn()
    const subject = controller({ factory, verify, isApproved: () => approved, onStateChanged })
    await subject.ensure(subjectPlugin)
    onStateChanged.mockClear()
    verify.mockReturnValueOnce(verification.promise)

    const activation = subject.ensure(subjectPlugin)
    approved = false
    verification.resolve()
    await expect(activation).rejects.toThrow('no longer approved')

    expect(subject.activationError(subjectPlugin.pluginKey)).toBeNull()
    expect(subject.state(subjectPlugin.pluginKey).state).toBe('running')
    expect(handle.dispose).not.toHaveBeenCalled()
    expect(onStateChanged).not.toHaveBeenCalled()
    approved = true
    await expect(subject.ensure(subjectPlugin)).resolves.toBe(handle)
    expect(factory).toHaveBeenCalledOnce()
    await subject.dispose()
  })

  it('notifies when an existing worker clears its activation error without restarting', async () => {
    const subjectPlugin = await plugin()
    const verify = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const handle = worker(['run'])
    const factory = vi.fn<PluginWorkerFactory>().mockResolvedValue(handle)
    const observedErrors: (string | null)[] = []
    const onStateChanged = vi.fn(() => {
      observedErrors.push(subject.activationError(subjectPlugin.pluginKey))
    })
    const subject = controller({ factory, verify, isApproved: () => true, onStateChanged })
    await subject.ensure(subjectPlugin)
    const failure = new Error('integrity verification interrupted')
    verify.mockRejectedValueOnce(failure)
    await expect(subject.ensure(subjectPlugin)).rejects.toBe(failure)
    expect(subject.activationError(subjectPlugin.pluginKey)).toBe(failure.message)
    expect(subject.state(subjectPlugin.pluginKey).state).toBe('running')
    onStateChanged.mockClear()
    observedErrors.length = 0

    await expect(subject.ensure(subjectPlugin)).resolves.toBe(handle)

    expect(subject.activationError(subjectPlugin.pluginKey)).toBeNull()
    expect(factory).toHaveBeenCalledOnce()
    expect(onStateChanged).toHaveBeenCalledExactlyOnceWith(subjectPlugin.pluginKey)
    expect(observedErrors).toEqual([null])
    await subject.dispose()
  })

  it('disposes a worker whose approval changes while the process starts', async () => {
    const subjectPlugin = await plugin()
    let approved = true
    let finishStart!: (handle: PluginWorkerHandle) => void
    const factory = vi.fn<PluginWorkerFactory>(
      () => new Promise<PluginWorkerHandle>((resolve) => (finishStart = resolve))
    )
    const subject = controller({
      factory,
      verify: async () => undefined,
      isApproved: () => approved
    })
    const startedWorker = worker(['run'])

    const activation = subject.ensure(subjectPlugin)
    await vi.waitFor(() => expect(factory).toHaveBeenCalledOnce())
    approved = false
    finishStart(startedWorker)

    await expect(activation).rejects.toThrow('disabled during activation')
    expect(startedWorker.dispose).toHaveBeenCalledOnce()
    await subject.dispose()
  })

  it('rejects and stops workers that register undeclared commands', async () => {
    const subjectPlugin = await plugin()
    const startedWorker = worker(['run', 'undeclared'])
    const subject = controller({
      factory: vi.fn<PluginWorkerFactory>().mockResolvedValue(startedWorker),
      verify: async () => undefined,
      isApproved: () => true
    })

    await expect(subject.ensure(subjectPlugin)).rejects.toThrow(
      'registered undeclared command undeclared'
    )
    expect(startedWorker.dispose).toHaveBeenCalledOnce()
    await subject.dispose()
  })

  it('rejects workers that register declarative action aliases', async () => {
    const base = await plugin()
    const subjectPlugin: ValidDiscoveredPlugin = {
      ...base,
      manifest: pluginManifestSchema.parse({
        ...base.manifest,
        contributes: {
          ...base.manifest.contributes,
          commands: [{ id: 'tasks', title: 'Tasks', action: 'view.tasks' }]
        }
      })
    }
    const startedWorker = worker(['tasks'])
    const subject = controller({
      factory: vi.fn<PluginWorkerFactory>().mockResolvedValue(startedWorker),
      verify: async () => undefined,
      isApproved: () => true
    })

    await expect(subject.ensure(subjectPlugin)).rejects.toThrow(
      'registered undeclared command tasks'
    )
    expect(startedWorker.dispose).toHaveBeenCalledOnce()
    await subject.dispose()
  })

  it('runs a live resource handler read-only and never offers it as a command', async () => {
    const base = await plugin()
    const { handler } = BUILD_RESOURCE_DECLARATION
    const subjectPlugin: ValidDiscoveredPlugin = {
      ...base,
      manifest: pluginManifestSchema.parse({
        ...base.manifest,
        pluginApi: 2,
        requires: { commands: 1, projects: 1, invocation: 1, liveResources: 1 },
        capabilities: [{ kind: 'projects:read' }, { kind: 'liveResources:provide' }],
        contributes: {
          commands: [{ id: 'run', title: 'Run' }],
          liveResources: [BUILD_RESOURCE_DECLARATION]
        }
      })
    }
    const registry = createPluginExtensionRegistry()
    const factory = vi.fn<PluginWorkerFactory>().mockResolvedValue(worker(['run', handler]))
    const subject = controller({
      factory,
      registry,
      verify: async () => undefined,
      isApproved: () => true
    })

    await subject.ensure(subjectPlugin)
    expect(factory.mock.calls[0]?.[0].prepare).toMatchObject({
      commands: [handler, 'run'],
      readOnly: [handler]
    })
    expect(
      registry.resolveAll(PLUGIN_COMMAND_EXTENSION_POINT).map(({ providerId }) => providerId)
    ).toEqual(['run'])
    await subject.dispose()
  })
})
