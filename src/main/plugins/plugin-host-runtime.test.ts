import { describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pluginWorkerChildMessageSchema } from '../../shared/plugins/plugin-host-protocol'
import { createPluginWorkerRuntime, type PluginWorkerQuirkyApi } from './plugin-host-runtime'

describe('plugin worker shutdown', () => {
  it('normalizes either manifest separator before importing the worker', async () => {
    const importModule = vi.fn(async () => ({ default: vi.fn() }))
    const runtime = createPluginWorkerRuntime({ send: vi.fn(), importModule })

    await runtime.handleMessage({
      type: 'init',
      pluginId: 'quirky-samples.demo',
      pluginRoot: join('plugin-root'),
      mainEntry: 'nested\\worker.js',
      grantedCapabilities: []
    })

    expect(importModule).toHaveBeenCalledWith(
      pathToFileURL(join('plugin-root', 'nested', 'worker.js')).href
    )
  })

  it('awaits an optional deactivate export before exiting', async () => {
    let finishDeactivate!: () => void
    const deactivate = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishDeactivate = resolve
        })
    )
    const send = vi.fn()
    const exit = vi.fn()
    const runtime = createPluginWorkerRuntime({
      send,
      exit,
      importModule: async () => ({ default: vi.fn(), deactivate })
    })
    await runtime.handleMessage({
      type: 'init',
      pluginId: 'quirky-samples.demo',
      pluginRoot: '/plugin',
      mainEntry: 'worker.js',
      grantedCapabilities: []
    })

    const shutdown = runtime.handleMessage({ type: 'shutdown' })
    await Promise.resolve()
    expect(deactivate).toHaveBeenCalledOnce()
    expect(exit).not.toHaveBeenCalled()
    finishDeactivate()
    await shutdown

    expect(exit).toHaveBeenCalledWith(0)
  })

  it('exits immediately when the plugin has no deactivate export', async () => {
    const exit = vi.fn()
    const runtime = createPluginWorkerRuntime({
      send: vi.fn(),
      exit,
      importModule: async () => ({ default: vi.fn() })
    })
    await runtime.handleMessage({
      type: 'init',
      pluginId: 'quirky-samples.demo',
      pluginRoot: '/plugin',
      mainEntry: 'worker.js',
      grantedCapabilities: []
    })

    await runtime.handleMessage({ type: 'shutdown' })

    expect(exit).toHaveBeenCalledWith(0)
  })
})

it('requires the complete API 2 handler set before acknowledging preparation', async () => {
  const send = vi.fn()
  const exit = vi.fn()
  const runtime = createPluginWorkerRuntime({
    send,
    exit,
    importModule: async () => ({ default: { prepare: () => undefined } })
  })
  await runtime.handleMessage({
    type: 'init',
    pluginId: 'lab.history',
    pluginRoot: '/plugin',
    mainEntry: 'worker.mjs',
    grantedCapabilities: [],
    prepare: {
      activationId: 'b5e54848-efc5-4761-bb8a-756fa2b26003',
      contracts: { commands: 1 },
      commands: ['run']
    }
  })
  expect(send).toHaveBeenCalledWith({
    type: 'fatal',
    error: expect.stringContaining('missing declared command')
  })
  expect(exit).toHaveBeenCalledWith(1)
})

it('keeps a notebook command’s authenticated caller separate from its input', async () => {
  const send = vi.fn()
  type Registry = {
    command(id: string, handler: (context: { invocation?: unknown }) => unknown): void
  }
  const runtime = createPluginWorkerRuntime({
    send,
    importModule: async () => ({
      default: {
        prepare: (registry: Registry) => {
          registry.command('write', (context) => context.invocation ?? null)
        }
      }
    })
  })
  await runtime.handleMessage({
    type: 'init',
    pluginId: 'lab.notebook',
    pluginRoot: '/notebook',
    mainEntry: 'worker.mjs',
    grantedCapabilities: [],
    prepare: {
      activationId: 'b5e54848-efc5-4761-bb8a-756fa2b26003',
      contracts: { commands: 1, invocation: 1 },
      commands: ['write']
    }
  })
  const command = {
    type: 'invokeCommand',
    commandId: 'write',
    args: { invocation: { kind: 'desktop', subject: 'owner', projectKeys: ['project:b'] } }
  }
  const caller = { kind: 'local-cli', subject: 'cli', projectKeys: ['project:a'] }
  await runtime.handleMessage({ ...command, callId: 1, invocation: caller })
  await runtime.handleMessage({ ...command, callId: 2 })
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'commandResult', callId: 1, ok: true, value: caller })
  )
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'commandResult', callId: 2, ok: true, value: null })
  )
})

it('reports a long command failure in a message the host accepts', async () => {
  const send = vi.fn()
  const runtime = createPluginWorkerRuntime({
    send,
    importModule: async () => ({
      default: (quirky: PluginWorkerQuirkyApi) => {
        quirky.commands.register('run', () => {
          throw new Error(`git failed: ${'x'.repeat(10_000)}`)
        })
      }
    })
  })
  await runtime.handleMessage({
    type: 'init',
    pluginId: 'quirky-samples.demo',
    pluginRoot: '/plugin',
    mainEntry: 'worker.js',
    grantedCapabilities: []
  })

  await runtime.handleMessage({ type: 'invokeCommand', callId: 1, commandId: 'run' })

  expect(pluginWorkerChildMessageSchema.parse(send.mock.lastCall?.[0])).toMatchObject({
    type: 'commandResult',
    callId: 1,
    ok: false,
    error: expect.stringContaining('git failed: xxx')
  })
})

it('sends durable waits and signals to their host methods', async () => {
  const send = vi.fn()
  type Registry = {
    command(
      id: string,
      handler: (context: {
        jobs: Record<'wait' | 'signal', (input: unknown) => Promise<unknown>>
      }) => void
    ): void
  }
  const runtime = createPluginWorkerRuntime({
    send,
    importModule: async () => ({
      default: {
        prepare: (registry: Registry) => {
          registry.command('run', (context) => {
            void context.jobs.wait({ step: 'wait' })
            void context.jobs.signal({ step: 'signal' })
          })
        }
      }
    })
  })
  await runtime.handleMessage({
    type: 'init',
    pluginId: 'lab.waits',
    pluginRoot: '/waits',
    mainEntry: 'worker.mjs',
    grantedCapabilities: [],
    prepare: {
      activationId: 'b5e54848-efc5-4761-bb8a-756fa2b26003',
      contracts: { commands: 1, jobs: 1, 'jobs.waits': 1 },
      commands: ['run']
    }
  })
  void runtime.handleMessage({ type: 'invokeCommand', callId: 1, commandId: 'run' })
  await vi.waitFor(() => {
    for (const step of ['wait', 'signal']) {
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'hostCall', method: `jobs.${step}`, params: { step } })
      )
    }
  })
})
