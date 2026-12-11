import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { PLUGIN_WORKSPACE_TERMINAL_LIMIT } from '../../shared/plugins/plugin-host-api'
import { fingerprintPluginConsent } from '../../shared/plugins/plugin-consent-fingerprint'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { assertPluginWorkerCommand } from './plugin-command-invocation'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { PluginPanelPushHub } from './plugin-panel-push-hub'
import { bindPluginHostServices, type PluginRuntimeDelegate } from './plugin-host-service-bindings'
import {
  executePluginHostCall,
  PluginHostServiceError,
  type PluginHostServices
} from './plugin-host-methods'

function createServices(storageSet: PluginHostServices['storage']['set']): PluginHostServices {
  return {
    resolveActiveWorktreeContext: vi.fn().mockResolvedValue(null),
    listWorktreeTerminals: vi.fn().mockResolvedValue([]),
    sendTerminalText: vi.fn().mockResolvedValue({ accepted: true }),
    dispatchPluginNotification: vi.fn().mockResolvedValue({ delivered: true }),
    storage: {
      get: vi.fn(),
      set: storageSet,
      delete: vi.fn(),
      keys: vi.fn().mockReturnValue([])
    },
    secrets: {
      get: vi.fn().mockResolvedValue({ ok: true, value: null }),
      set: vi.fn().mockResolvedValue({ ok: true }),
      delete: vi.fn()
    },
    settings: {
      getAll: vi.fn().mockReturnValue({}),
      set: vi.fn().mockReturnValue({ ok: true })
    },
    subscribeEvents: vi.fn().mockReturnValue([]),
    invokeOwnCommand: vi.fn().mockResolvedValue('done'),
    publishToPanels: vi.fn().mockReturnValue(2),
    openOwnPanel: vi.fn().mockReturnValue(true)
  }
}

describe('executePluginHostCall mutation auditing', () => {
  it('rejects prototype-sensitive storage keys before any host service call', async () => {
    const storageSet = vi.fn().mockReturnValue({ ok: true })
    const outcome = await executePluginHostCall({
      pluginId: 'quirky-samples.demo',
      method: 'storage.set',
      params: { key: '__proto__', value: 42 },
      viaPanel: false,
      grantedCapabilities: ['storage'],
      services: createServices(storageSet),
      audit: { record: vi.fn().mockResolvedValue(undefined) }
    })

    expect(outcome).toMatchObject({ ok: false, code: 'invalid_params' })
    expect(storageSet).not.toHaveBeenCalled()
  })

  it('rejects non-JSON storage values before any host service call', async () => {
    const storageSet = vi.fn().mockReturnValue({ ok: true })
    const outcome = await executePluginHostCall({
      pluginId: 'quirky-samples.demo',
      method: 'storage.set',
      params: { key: 'created', value: new Date() },
      viaPanel: false,
      grantedCapabilities: ['storage'],
      services: createServices(storageSet),
      audit: { record: vi.fn().mockResolvedValue(undefined) }
    })

    expect(outcome).toMatchObject({ ok: false, code: 'invalid_params' })
    expect(storageSet).not.toHaveBeenCalled()
  })

  it('fails closed before a mutation when the audit intent cannot be recorded', async () => {
    const storageSet = vi.fn().mockReturnValue({ ok: true })
    const outcome = await executePluginHostCall({
      pluginId: 'quirky-samples.demo',
      method: 'storage.set',
      params: { key: 'answer', value: 42 },
      viaPanel: false,
      grantedCapabilities: ['storage'],
      services: createServices(storageSet),
      audit: { record: vi.fn().mockRejectedValue(new Error('disk full')) }
    })

    expect(outcome).toMatchObject({ ok: false, code: 'action_failed' })
    expect(storageSet).not.toHaveBeenCalled()
  })

  it('records an intent before the mutation and its outcome afterward', async () => {
    const order: string[] = []
    const storageSet = vi.fn(() => {
      order.push('mutation')
      return { ok: true as const }
    })
    const record = vi.fn(async (entry: { outcome: string }) => {
      order.push(`audit:${entry.outcome}`)
    })

    const outcome = await executePluginHostCall({
      pluginId: 'quirky-samples.demo',
      method: 'storage.set',
      params: { key: 'answer', value: 42 },
      viaPanel: false,
      grantedCapabilities: ['storage'],
      services: createServices(storageSet),
      audit: { record }
    })

    expect(outcome).toEqual({ ok: true, value: { ok: true } })
    expect(order).toEqual(['audit:attempt', 'mutation', 'audit:ok'])
  })

  it('refuses mutations when no audit writer is configured', async () => {
    const storageSet = vi.fn().mockReturnValue({ ok: true })
    const outcome = await executePluginHostCall({
      pluginId: 'quirky-samples.demo',
      method: 'storage.set',
      params: { key: 'answer', value: 42 },
      viaPanel: false,
      grantedCapabilities: ['storage'],
      services: createServices(storageSet)
    })

    expect(outcome).toMatchObject({ ok: false, code: 'unavailable' })
    expect(storageSet).not.toHaveBeenCalled()
  })
})

function createTerminalHarness(terminalHandles: string[]): {
  delegate: PluginRuntimeDelegate
  services: PluginHostServices
} {
  const delegate: PluginRuntimeDelegate = {
    resolveActiveWorktreeContext: vi.fn().mockResolvedValue({
      worktreeId: 'worktree-1',
      path: '/Users/private/repo',
      branch: 'main',
      displayName: 'Repo'
    }),
    listTerminals: vi.fn().mockResolvedValue({
      terminals: terminalHandles.map((handle) => ({ handle, title: null }))
    }),
    sendTerminal: vi.fn().mockResolvedValue({ accepted: true }),
    dispatchPluginNotification: vi.fn().mockResolvedValue({ delivered: true })
  }
  return {
    delegate,
    services: {
      ...bindPluginHostServices({
        delegate,
        pluginsDataDir: join(tmpdir(), 'plugin-host-methods-test'),
        subscribeEvents: vi.fn().mockReturnValue([])
      }),
      invokeOwnCommand: vi.fn(),
      publishToPanels: vi.fn(),
      openOwnPanel: vi.fn()
    }
  }
}

it('only a consented worker can hide and show a project on its host', async () => {
  const { delegate } = createTerminalHarness([])
  const project: { hiddenAt?: number } = {}
  delegate.updateRepo = async (selector, { hiddenAt }) => {
    if (
      typeof selector === 'string' ||
      selector.selector !== 'id:project-1' ||
      selector.hostId !== 'local'
    ) {
      throw new Error('Project not found on this host')
    }
    if (hiddenAt === null) {
      delete project.hiddenAt
    } else {
      project.hiddenAt = hiddenAt
    }
    return project
  }
  const services = {
    ...createServices(vi.fn()),
    ...bindPluginHostServices({
      delegate,
      pluginsDataDir: join(tmpdir(), 'plugin-host-methods-test'),
      subscribeEvents: () => []
    })
  }
  const call = (hidden: boolean, approved: boolean, viaPanel = false) =>
    executePluginHostCall({
      pluginId: 'quirky-samples.demo',
      method: 'project.setHidden',
      params: { projectId: 'project-1', hidden },
      viaPanel,
      grantedCapabilities: approved ? ['project:visibility'] : [],
      services,
      audit: { record: async () => undefined }
    })

  await expect(call(true, false)).resolves.toMatchObject({ ok: false })
  await expect(call(true, true, true)).resolves.toMatchObject({ ok: false })
  expect(project.hiddenAt).toBeUndefined()
  await expect(call(true, true)).resolves.toEqual({ ok: true, value: { hidden: true } })
  expect(project.hiddenAt).toEqual(expect.any(Number))
  await expect(call(false, true)).resolves.toEqual({ ok: true, value: { hidden: false } })
  expect(project.hiddenAt).toBeUndefined()
})

async function sendTerminalText(
  services: PluginHostServices,
  terminalId: string
): ReturnType<typeof executePluginHostCall> {
  return executePluginHostCall({
    pluginId: 'quirky-samples.demo',
    method: 'terminal.sendText',
    params: { terminalId, text: 'echo hi', enter: true },
    viaPanel: true,
    grantedCapabilities: ['terminal:send'],
    services,
    audit: { record: vi.fn().mockResolvedValue(undefined) }
  })
}

describe('terminal.sendText explicit worktree routing', () => {
  it('performs one bounded list and zero sends when the terminal is outside the worktree', async () => {
    const { delegate, services } = createTerminalHarness(['terminal:local:other'])

    const outcome = await sendTerminalText(services, 'terminal:ssh:requested')

    expect(outcome).toMatchObject({ ok: false, code: 'action_failed' })
    expect(delegate.resolveActiveWorktreeContext).toHaveBeenCalledTimes(1)
    expect(delegate.listTerminals).toHaveBeenCalledTimes(1)
    expect(delegate.listTerminals).toHaveBeenCalledWith(
      'id:worktree-1',
      PLUGIN_WORKSPACE_TERMINAL_LIMIT,
      { includeVisualLayouts: false }
    )
    expect(delegate.sendTerminal).not.toHaveBeenCalled()
  })

  it.each(['terminal:local:one', 'terminal:ssh:opaque-provider-id'])(
    'performs one bounded list and one send for provider-agnostic id %s',
    async (terminalId) => {
      const { delegate, services } = createTerminalHarness([terminalId])

      const outcome = await sendTerminalText(services, terminalId)

      expect(outcome).toEqual({ ok: true, value: { accepted: true } })
      expect(delegate.resolveActiveWorktreeContext).toHaveBeenCalledTimes(1)
      expect(delegate.listTerminals).toHaveBeenCalledTimes(1)
      expect(delegate.listTerminals).toHaveBeenCalledWith(
        'id:worktree-1',
        PLUGIN_WORKSPACE_TERMINAL_LIMIT,
        { includeVisualLayouts: false }
      )
      expect(delegate.sendTerminal).toHaveBeenCalledTimes(1)
      expect(delegate.sendTerminal).toHaveBeenCalledWith(
        terminalId,
        {
          text: 'echo hi',
          enter: true
        },
        { inputKind: 'driving' }
      )
      expect(vi.mocked(delegate.listTerminals).mock.invocationCallOrder[0]!).toBeLessThan(
        vi.mocked(delegate.sendTerminal).mock.invocationCallOrder[0]!
      )
    }
  )

  it('bounds workspace.readContext and omits the provider path', async () => {
    const handles = Array.from(
      { length: PLUGIN_WORKSPACE_TERMINAL_LIMIT + 10 },
      (_, index) => `terminal:local:${index}`
    )
    const { delegate, services } = createTerminalHarness(handles)

    const outcome = await executePluginHostCall({
      pluginId: 'quirky-samples.demo',
      method: 'workspace.readContext',
      params: {},
      viaPanel: true,
      grantedCapabilities: ['workspace:read'],
      services
    })

    expect(outcome).toMatchObject({
      ok: true,
      value: { branch: 'main', displayName: 'Repo' }
    })
    expect(outcome).not.toHaveProperty('value.path')
    expect(outcome).not.toHaveProperty('value.worktreeId')
    expect(outcome.ok && (outcome.value as { terminals: unknown[] }).terminals).toHaveLength(
      PLUGIN_WORKSPACE_TERMINAL_LIMIT
    )
    expect(delegate.listTerminals).toHaveBeenCalledTimes(1)
  })
})

describe('terminal.sendText', () => {
  it('returns the runtime send acceptance', async () => {
    const { delegate, services } = createTerminalHarness(['terminal:local:one'])

    const outcome = await sendTerminalText(services, 'terminal:local:one')

    expect(outcome).toEqual({ ok: true, value: { accepted: true } })
    expect(delegate.sendTerminal).toHaveBeenCalledTimes(1)
  })
})

describe('own-plugin and desktop-link host methods', () => {
  const audit = { record: vi.fn().mockResolvedValue(undefined) }
  const call = (
    method: string,
    params: unknown,
    grantedCapabilities: Parameters<typeof executePluginHostCall>[0]['grantedCapabilities'],
    services = createServices(vi.fn())
  ): ReturnType<typeof executePluginHostCall> =>
    executePluginHostCall({
      pluginId: 'quirky-samples.demo',
      method,
      params,
      viaPanel: true,
      grantedCapabilities,
      services,
      audit
    })

  it.each([
    ['commands.invoke', { id: 'run' }],
    ['panels.open', { panelId: 'main' }],
    ['service.fetch', { serviceId: 'api', path: '/x' }],
    ['browser.openTab', { url: 'https://example.com' }],
    ['browser.focusTab', { tabId: 'tab-1' }],
    ['shell.openExternal', { url: 'https://example.com' }]
  ] as const)('%s is denied without its capability', async (method, params) => {
    await expect(call(method, params, ['storage'])).resolves.toMatchObject({
      ok: false,
      code: 'capability_denied'
    })
  })

  it('dispatches commands.invoke, panels.open and panels.publish to own-plugin services', async () => {
    const services = createServices(vi.fn())

    await expect(
      call('commands.invoke', { id: 'run', args: 1 }, ['panel:invoke'], services)
    ).resolves.toEqual({ ok: true, value: { result: 'done' } })
    await expect(
      call('panels.open', { panelId: 'main' }, ['panel:invoke'], services)
    ).resolves.toEqual({ ok: true, value: { opened: true } })
    expect(services.invokeOwnCommand).toHaveBeenCalledWith('run', 1)
    expect(services.openOwnPanel).toHaveBeenCalledWith('main')
  })

  it('answers unavailable when the service backing a method is absent', async () => {
    await expect(
      call('service.fetch', { serviceId: 'api', path: '/x' }, ['service'])
    ).resolves.toMatchObject({ ok: false, code: 'unavailable' })
  })

  it('surfaces a typed service error code and audits only the URL origin', async () => {
    const services = {
      ...createServices(vi.fn()),
      openExternal: vi.fn().mockRejectedValue(new PluginHostServiceError('url_not_allowed', 'no'))
    }
    audit.record.mockClear()

    await expect(
      call(
        'shell.openExternal',
        { url: 'https://example.com/a?token=secret' },
        ['shell:openExternal'],
        services
      )
    ).resolves.toMatchObject({ ok: false, code: 'url_not_allowed' })
    expect(audit.record.mock.calls[0]?.[0].summary).toBe('origin=https://example.com')
  })

  it('audits service.fetch without the URL path or query', async () => {
    const services = {
      ...createServices(vi.fn()),
      serviceFetch: vi.fn().mockResolvedValue({ status: 200, headers: {}, body: '' })
    }
    audit.record.mockClear()

    await call(
      'service.fetch',
      { serviceId: 'api', path: '/reset/SECRET_TOKEN?k=v' },
      ['service'],
      services
    )
    const summaries = audit.record.mock.calls.map((entry) => entry[0].summary)
    expect(summaries.length).toBeGreaterThan(0)
    for (const summary of summaries) {
      expect(summary).toBe('service=api method=GET')
    }
  })

  it('maps a command the plugin does not contribute to invalid_request', async () => {
    const manifest = pluginManifestSchema.parse({
      manifestVersion: 1,
      id: 'demo',
      publisher: 'quirky-samples',
      name: 'demo',
      version: '1.0.0',
      engines: { quirky: '>=1.0.0' },
      pluginApi: 1,
      contributes: { commands: [] },
      capabilities: []
    })
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: 'quirky-samples.demo',
      rootDir: '/plugins/demo',
      manifest,
      consentFingerprint: fingerprintPluginConsent(manifest, 'content-demo'),
      contentHash: 'content-demo',
      isDev: false
    }
    const services = {
      ...createServices(vi.fn()),
      invokeOwnCommand: vi.fn(async (id: string) => assertPluginWorkerCommand(plugin, id))
    }

    await expect(
      call('commands.invoke', { id: 'nope' }, ['panel:invoke'], services)
    ).resolves.toMatchObject({
      ok: false,
      code: 'invalid_request'
    })
  })
})

describe('PluginPanelPushHub oversize pushes', () => {
  const big = 'x'.repeat(1024 * 1024)

  it('throws payload_too_large for an oversize worker publish', () => {
    const hub = new PluginPanelPushHub(vi.fn())
    expect(() =>
      hub.publish({ kind: 'publish', pluginKey: 'quirky-samples.demo', topic: 't', data: big })
    ).toThrow(expect.objectContaining({ code: 'payload_too_large' }))
  })

  it('drops an oversize service-event push and reports zero deliveries', () => {
    const log = vi.fn()
    const hub = new PluginPanelPushHub(log)
    expect(
      hub.publish({
        kind: 'service-event',
        pluginKey: 'quirky-samples.demo',
        serviceId: 'api',
        event: 'e',
        data: big
      })
    ).toBe(0)
    expect(log).toHaveBeenCalled()
  })
})
