import { afterEach, describe, expect, it, vi } from 'vitest'
import { eraseRpcMethods, type RpcContext, type RpcMethod } from '../core'
import type { PluginService } from '../../../plugins/plugin-service'
import { PLUGIN_METHODS, setPluginServiceForRpc } from './plugins'

const SESSION_TOKEN = 's'.repeat(43)

function method(name: string): RpcMethod {
  const found = eraseRpcMethods(PLUGIN_METHODS).find((entry) => entry.name === name)
  if (!found) {
    throw new Error(`missing ${name}`)
  }
  if ('stream' in found) {
    throw new Error(`${name} is streaming`)
  }
  return found
}

function context(connectionId?: string): RpcContext {
  return { runtime: {} as RpcContext['runtime'], connectionId, clientId: 'paired-device' }
}

afterEach(() => setPluginServiceForRpc(null))

describe('plugin panel serve RPC identity', () => {
  it('leaves the raw panel envelope for session resolution and admission', () => {
    const schema = method('plugins.panelAction').params!

    expect(
      schema.safeParse({
        pluginId: 'quirky-samples.other',
        unexpected: 'x'.repeat(100_000)
      }).success
    ).toBe(true)
  })

  it('binds panel loading and actions to the same runtime connection owner', async () => {
    const service = {
      whenReady: vi.fn().mockResolvedValue(undefined),
      panels: {
        open: vi.fn().mockResolvedValue({ html: '<p>panel</p>', sessionToken: SESSION_TOKEN }),
        execute: vi.fn().mockResolvedValue({ ok: true, value: { branch: 'main' } }),
        bindOwnerSignal: vi.fn(),
        revokeOwner: vi.fn()
      }
    } as unknown as PluginService
    setPluginServiceForRpc(service)
    const rpcContext = context('connection-one')

    await expect(
      method('plugins.readPanelEntry').handler(
        { pluginKey: 'quirky-samples.demo', panelId: 'dashboard' },
        rpcContext
      )
    ).resolves.toEqual({ html: '<p>panel</p>', sessionToken: SESSION_TOKEN })
    expect(service.panels.open).toHaveBeenCalledWith(
      'runtime:connection-one',
      'quirky-samples.demo',
      'dashboard'
    )

    await expect(
      method('plugins.panelAction').handler(
        { sessionToken: SESSION_TOKEN, action: 'workspace.readContext', params: {} },
        rpcContext
      )
    ).resolves.toEqual({ outcome: { ok: true, value: { branch: 'main' } } })
    expect(service.panels.execute).toHaveBeenCalledWith('runtime:connection-one', {
      sessionToken: SESSION_TOKEN,
      action: 'workspace.readContext',
      params: {}
    })
  })
})

describe('plugins.panelPushSubscribe', () => {
  it('delivers pushes for the subscribed plugin and unsubscribes on abort', async () => {
    let listener: ((push: unknown) => void) | null = null
    const stop = vi.fn()
    const stopChanges = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this fixture implements the subscriptions and session binding used by the handler.
    setPluginServiceForRpc({
      whenReady: vi.fn().mockResolvedValue(undefined),
      panels: { bindOwnerSignal: vi.fn() },
      onChanged: () => stopChanges,
      panelPush: {
        subscribe: vi.fn((next: (push: unknown) => void) => {
          listener = next
          return stop
        })
      }
    } as unknown as PluginService)
    const streaming = eraseRpcMethods(PLUGIN_METHODS).find(
      (entry) => entry.name === 'plugins.panelPushSubscribe'
    )
    if (!streaming || !('stream' in streaming)) {
      throw new Error('missing streaming method')
    }
    const abort = new AbortController()
    const emit = vi.fn()

    const done = streaming.handler(
      { pluginKey: 'quirky-samples.demo' },
      { ...context('c'), signal: abort.signal },
      emit
    )
    await vi.waitFor(() => expect(listener).not.toBeNull())
    const mine = { pluginKey: 'quirky-samples.demo', kind: 'publish', topic: 't', data: 1 }
    listener!(mine)
    listener!({ ...mine, pluginKey: 'quirky-samples.other' })
    abort.abort()
    await done

    expect(emit.mock.calls).toEqual([[{ type: 'ready' }], [{ type: 'push', push: mine }]])
    expect(stop).toHaveBeenCalledTimes(1)
    expect(stopChanges).toHaveBeenCalledOnce()
  })
})
