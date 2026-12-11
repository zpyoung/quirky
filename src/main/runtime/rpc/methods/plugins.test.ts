import { afterEach, describe, expect, it, vi } from 'vitest'
import { eraseRpcMethods, type RpcContext, type RpcMethod } from '../core'
import type { PluginService } from '../../../plugins/plugin-service'
import { PLUGIN_METHODS, setPluginServiceForRpc } from './plugins'
import { MOBILE_PANEL_CHUNK_CHARS } from '../../../../shared/plugins/mobile-plugin-panel-wire'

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

it('streams a phone’s approved main panel in bounded reads and revokes it when closed', async () => {
  const html = `<p>${'p'.repeat(MOBILE_PANEL_CHUNK_CHARS)}</p>`
  const stopped = vi.fn()
  const revoked = vi.fn()
  const opened = vi.fn().mockResolvedValue({ html, sessionToken: SESSION_TOKEN })
  // SAFETY: only the panel controller and its readiness/notification seams are used by this fixture.
  setPluginServiceForRpc({
    whenReady: vi.fn().mockResolvedValue(undefined),
    panels: {
      open: opened,
      revokeOwner: revoked,
      isCurrent: vi.fn().mockReturnValue(true)
    },
    onChanged: () => () => undefined,
    panelPush: { subscribe: () => stopped }
  } as unknown as PluginService)
  const open = eraseRpcMethods(PLUGIN_METHODS).find(
    ({ name }) => name === 'plugins.mobile.panelOpen'
  )
  if (!open || !('stream' in open)) {
    throw new Error('missing phone panel stream')
  }
  const caller = {
    ...context('phone-one'),
    clientKind: 'mobile' as const,
    signal: new AbortController().signal
  }
  const handle = '9ede633e-8aee-48a0-b134-ff0458042c8c'
  const emit = vi.fn()
  const task = open.handler(
    { pluginKey: 'quirky-samples.demo', panelId: 'dashboard', handle },
    caller,
    emit
  )
  try {
    await vi.waitFor(() =>
      expect(emit).toHaveBeenCalledWith({
        type: 'ready',
        length: html.length,
        sessionToken: SESSION_TOKEN
      })
    )
    expect(opened).toHaveBeenCalledWith(
      expect.any(String),
      'quirky-samples.demo',
      'dashboard',
      'main'
    )
    const read = method('plugins.mobile.panelRead')
    await expect(
      read.handler({ handle, offset: 0 }, { ...caller, connectionId: 'phone-two' })
    ).rejects.toThrow('no longer active')
    await expect(read.handler({ handle, offset: 0 }, caller)).resolves.toEqual({
      offset: 0,
      text: html.slice(0, MOBILE_PANEL_CHUNK_CHARS)
    })
    await expect(
      read.handler({ handle, offset: MOBILE_PANEL_CHUNK_CHARS }, caller)
    ).resolves.toEqual({
      offset: MOBILE_PANEL_CHUNK_CHARS,
      text: html.slice(MOBILE_PANEL_CHUNK_CHARS)
    })
    expect(
      method('plugins.mobile.panelAction').params?.safeParse({
        handle,
        sessionToken: SESSION_TOKEN,
        action: 'shell.openExternal'
      }).success
    ).toBe(false)
  } finally {
    await method('plugins.mobile.panelClose').handler({ handle }, caller)
    await task
  }
  expect(stopped).toHaveBeenCalledOnce()
  expect(revoked).toHaveBeenCalledOnce()
})
