import { afterEach, describe, expect, it, vi } from 'vitest'
import { eraseRpcMethods, type RpcContext, type RpcMethod } from '../core'
import type { PluginService } from '../../../plugins/plugin-service'
import type { LoopNestedWork } from '../../../fork-loops/loop-nested-work'
import { bindLoopNestedWork } from './fork-loops/service-binding'
import { PLUGIN_METHODS, setPluginServiceForRpc } from './plugins'
import { MOBILE_PANEL_CHUNK_CHARS } from '../../../../shared/plugins/mobile-plugin-panel-wire'

import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/electron-remote-runtime-client-capabilities'
import { peerCatalog, protocolForHost } from '../../../plugins/plugin-client-protocol'
import type { PluginListEntry } from '../../../plugins/plugin-list-projection'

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

it('rejects paired clients on Avatar action routes before starting a plugin', async () => {
  for (const name of ['plugins.listActions', 'plugins.runAction']) {
    await expect(
      method(name).handler(
        {},
        {
          ...context(),
          caller: { kind: 'paired-device', deviceId: 'phone' }
        }
      )
    ).rejects.toThrow('scope_denied')
  }
})

it.each([
  [
    'plugins.tools',
    { pluginKey: 'lab.index', generation: 'one', request: { method: 'call', input: {} } }
  ],
  ['plugins.invokeCommand', { pluginKey: 'lab.index', commandId: 'run' }]
])('%s says which loop its command works for', async (name, params) => {
  const invokeCommand = vi.fn(async (..._args: unknown[]) => null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both methods only look the plugin up and invoke a command.
  setPluginServiceForRpc({
    whenReady: async () => {},
    findValidPlugin: () => ({
      generation: 'one',
      manifest: { contributes: { tools: 'tools' } }
    }),
    invokeCommand
  } as unknown as PluginService)
  const cause = { payer: { loopId: 'loop-1', n: 1, attempt: 0, raceId: null } }
  const { runtime } = context()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a method only asks which loop its caller works for.
  bindLoopNestedWork(runtime, { causeOf: () => cause } as unknown as LoopNestedWork)
  await method(name).handler(params, { ...context(), runtime, caller: { kind: 'local-cli' } })
  expect(invokeCommand.mock.calls[0]?.at(-1)).toBe(cause)
})

it('reads a provider for the client that the transport named, never for the Avatar', async () => {
  const readProvider = vi.fn().mockResolvedValue({ available: false, reason: 'not_enabled' })
  setPluginServiceForRpc({ providers: { read: readProvider } } as unknown as PluginService)
  const { params, handler } = method('plugins.readProvider')
  const request = {
    pluginKey: 'lab.index',
    name: 'trace',
    version: 1,
    projectKey: 'folder:notes',
    input: {}
  }
  const { projectKey: _project, ...place } = request
  for (const refused of [
    { ...request, pluginKey: 'index' },
    { ...request, workspace: 'a' },
    place
  ]) {
    expect(params?.safeParse(refused).success).toBe(false)
  }
  expect(params?.safeParse({ ...place, workspace: 'repo::/work/app' }).success).toBe(true)
  const parsed = params?.parse(request)
  for (const caller of [undefined, { kind: 'avatar' as const, sessionId: 'one' }]) {
    await expect(handler(parsed, { ...context(), caller })).rejects.toThrow('scope_denied')
  }
  expect(readProvider).not.toHaveBeenCalled()
  await expect(
    handler(parsed, { ...context(), caller: { kind: 'paired-device', deviceId: 'phone' } })
  ).resolves.toEqual({ available: false, reason: 'not_enabled' })
  expect(readProvider).toHaveBeenCalledExactlyOnceWith(request, {
    kind: 'paired-device',
    subject: 'phone'
  })
})

it('renegotiates safe panels on reconnect without exposing host-only catalog fields', () => {
  const row = {
    pluginApi: 2,
    panels: [{ id: 'legacy', clientApi: 1 }, { id: 'new' }],
    developmentFolder: '/private/local',
    services: [{ command: 'local' }],
    tracking: { url: 'private' },
    slots: [{ id: 'button' }],
    commands: [{ id: 'execute' }],
    consentFingerprint: 'private',
    error: 'private'
  } as unknown as PluginListEntry
  const modern = {
    ...context('first'),
    clientCapabilities: [...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES]
  }
  const [full] = peerCatalog([row], modern)
  expect(full.panels).toHaveLength(2)
  expect(full.slots).toHaveLength(1)
  expect(JSON.stringify(full)).not.toContain('private')
  const [legacy] = peerCatalog([row], context('second'))
  expect(legacy.panels).toEqual([row.panels[0]])
  expect(legacy.slots).toBeUndefined()
  expect(legacy.services).toEqual([])
  expect(legacy.commands).toEqual([])
})

it('advertises both plugin APIs and the supported host contracts by default', () => {
  expect(protocolForHost()).toMatchObject({
    majors: [1, 2],
    contracts: { commands: 1, executionSnapshots: 1, agentUsage: 1 },
    slots: ['workspace', 'status', 'settings'],
    reload: true
  })
})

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
    const rpcContext = {
      ...context('connection-one'),
      caller: { kind: 'paired-device' as const, deviceId: 'phone' }
    }

    await expect(
      method('plugins.readPanelEntry').handler(
        { pluginKey: 'quirky-samples.demo', panelId: 'dashboard' },
        rpcContext
      )
    ).resolves.toEqual({ html: '<p>panel</p>', sessionToken: SESSION_TOKEN })
    expect(service.panels.open).toHaveBeenCalledWith(
      'runtime:connection-one',
      'quirky-samples.demo',
      'dashboard',
      undefined,
      1
    )

    await expect(
      method('plugins.panelAction').handler(
        { sessionToken: SESSION_TOKEN, action: 'workspace.readContext', params: {} },
        rpcContext
      )
    ).resolves.toEqual({ outcome: { ok: true, value: { branch: 'main' } } })
    expect(service.panels.execute).toHaveBeenCalledWith(
      'runtime:connection-one',
      {
        sessionToken: SESSION_TOKEN,
        action: 'workspace.readContext',
        params: {}
      },
      { kind: 'paired-device', subject: 'phone' }
    )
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
  const opened = vi.fn().mockResolvedValue({ html, sessionToken: SESSION_TOKEN, opensLinks: true })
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
        sessionToken: SESSION_TOKEN,
        opensLinks: true
      })
    )
    expect(opened).toHaveBeenCalledWith(
      expect.any(String),
      'quirky-samples.demo',
      'dashboard',
      'main',
      1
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

it('keeps a reopened phone panel usable when the previous open finishes late', async () => {
  const opening = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const tokens = new Map<string, string>()
  const oldToken = 'a'.repeat(43)
  const nextToken = 'b'.repeat(43)
  let first = true
  // SAFETY: only these controller operations and lifecycle subscriptions are used by the RPCs.
  setPluginServiceForRpc({
    whenReady: async () => undefined,
    panels: {
      async open(owner: string) {
        const token = first ? oldToken : nextToken
        if (first) {
          first = false
          opening.resolve()
          await release.promise
        }
        tokens.set(owner, token)
        return { html: '<p>Panel</p>', sessionToken: token }
      },
      revokeOwner: (owner: string) => tokens.delete(owner),
      execute: async (owner: string, call: { sessionToken: string }) =>
        tokens.get(owner) === call.sessionToken
          ? { ok: true, value: { replied: true } }
          : { ok: false, code: 'invalid_request', error: 'invalid panel session' }
    },
    onChanged: () => () => undefined,
    panelPush: { subscribe: () => () => undefined }
  } as unknown as PluginService)
  const open = eraseRpcMethods(PLUGIN_METHODS).find(
    ({ name }) => name === 'plugins.mobile.panelOpen'
  )
  if (!open || !('stream' in open)) {
    throw new Error('missing phone panel stream')
  }
  const parent = { ...context('phone-reopen'), clientKind: 'mobile' as const }
  const old = new AbortController()
  const next = new AbortController()
  const params = {
    handle: '55759716-8886-496c-9ada-e0638d7485da',
    pluginKey: 'quirky-samples.demo',
    panelId: 'dashboard'
  }
  const closed = method('plugins.mobile.panelClose')
  const emitOld = vi.fn()
  const emitNext = vi.fn()
  const pending = open.handler(params, { ...parent, signal: old.signal }, emitOld)
  let active: Promise<unknown> | undefined
  try {
    await opening.promise
    await closed.handler({ handle: params.handle }, parent)
    active = open.handler(params, { ...parent, signal: next.signal }, emitNext)
    await vi.waitFor(() =>
      expect(emitNext).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'ready', sessionToken: nextToken })
      )
    )
    release.resolve()
    await pending
    old.abort()
    const action = method('plugins.mobile.panelAction')
    const call = { handle: params.handle, action: 'commands.invoke', params: { id: 'ping' } }
    await expect(action.handler({ ...call, sessionToken: nextToken }, parent)).resolves.toEqual({
      outcome: { ok: true, value: { replied: true } }
    })
    await expect(
      action.handler({ ...call, sessionToken: oldToken }, parent)
    ).resolves.toMatchObject({
      outcome: { ok: false, code: 'invalid_request' }
    })
    expect(emitOld).not.toHaveBeenCalled()
  } finally {
    release.resolve()
    old.abort()
    next.abort()
    await Promise.all([pending, active])
  }
})
