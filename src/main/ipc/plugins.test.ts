import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest'
import { pluginAgentId } from '../../shared/plugins/plugin-agent-id'
import type { PluginLockfile } from '../../shared/plugins/plugin-install-lockfile'
import type { PluginService } from '../plugins/plugin-service'
import type { Store } from '../persistence'

const electronMocks = vi.hoisted(() => ({ handle: vi.fn(), on: vi.fn() }))
vi.mock('electron', () => ({
  ipcMain: { handle: electronMocks.handle, on: electronMocks.on }
}))

import {
  canRemoveInstalledPlugin,
  parsePluginConsentArgs,
  parsePluginInstallArgs,
  registerPluginHandlers
} from './plugins'
import { piDurableModelAccess } from '../pi-durable/durable-model-access'

beforeEach(() => {
  electronMocks.handle.mockReset()
  electronMocks.on.mockReset()
})

describe('plugin consent IPC schema', () => {
  it('requires the fingerprint reviewed by the caller', () => {
    expect(() =>
      parsePluginConsentArgs({ pluginKey: 'quirky-samples.demo', decision: 'approve' })
    ).toThrow()
  })

  it('accepts an explicit reviewed fingerprint', () => {
    expect(
      parsePluginConsentArgs({
        pluginKey: 'quirky-samples.demo',
        reviewedFingerprint: 'sha256-reviewed',
        decision: 'approve'
      })
    ).toEqual({
      pluginKey: 'quirky-samples.demo',
      reviewedFingerprint: 'sha256-reviewed',
      decision: 'approve'
    })
  })
})

describe('plugin install IPC schema', () => {
  it('requires a non-empty git ref', () => {
    expect(() =>
      parsePluginInstallArgs({ kind: 'git', url: 'https://example.com/plugin.git' })
    ).toThrow()
    expect(() =>
      parsePluginInstallArgs({ kind: 'git', url: 'https://example.com/plugin.git', ref: '   ' })
    ).toThrow()
  })

  it('accepts an explicit git ref', () => {
    expect(
      parsePluginInstallArgs({
        kind: 'git',
        url: 'https://example.com/plugin.git',
        ref: ' v1.2.3 '
      })
    ).toEqual({ kind: 'git', url: 'https://example.com/plugin.git', ref: 'v1.2.3' })
  })

  it('accepts HTTPS and SSH git transports', () => {
    expect(
      parsePluginInstallArgs({
        kind: 'git',
        url: 'ssh://git@example.com/acme/plugin.git',
        ref: 'main'
      })
    ).toEqual({
      kind: 'git',
      url: 'ssh://git@example.com/acme/plugin.git',
      ref: 'main'
    })
    expect(
      parsePluginInstallArgs({
        kind: 'git',
        url: 'git@example.com:acme/plugin.git',
        ref: 'main'
      })
    ).toEqual({ kind: 'git', url: 'git@example.com:acme/plugin.git', ref: 'main' })
  })

  it('rejects executable helpers and embedded HTTPS credentials', () => {
    expect(() =>
      parsePluginInstallArgs({ kind: 'git', url: 'ext::sh -c calc', ref: 'main' })
    ).toThrow()
    expect(() =>
      parsePluginInstallArgs({
        kind: 'git',
        url: 'https://user@example.com/plugin.git',
        ref: 'main'
      })
    ).toThrow()
  })
})

describe('plugin removal authority', () => {
  it('allows installed rows but refuses dev overrides and unknown keys', () => {
    const service = {
      getDiscovered: () => [
        { pluginKey: 'quirky-samples.installed', isDev: false },
        { pluginKey: 'quirky-samples.dev', isDev: true }
      ]
    } as unknown as PluginService

    expect(canRemoveInstalledPlugin(service, 'quirky-samples.installed')).toBe(true)
    expect(canRemoveInstalledPlugin(service, 'quirky-samples.dev')).toBe(false)
    expect(canRemoveInstalledPlugin(service, 'quirky-samples.unknown')).toBe(false)
  })

  it('refuses bundled installs because startup would restore them', () => {
    const service = {
      getDiscovered: () => [{ pluginKey: 'stablyai.quirky-theme', isDev: false }]
    } as unknown as PluginService
    const lock = {
      version: 1,
      plugins: {
        'stablyai.quirky-theme': {
          pluginKey: 'stablyai.quirky-theme',
          version: '1.0.0',
          source: { kind: 'bundled', bundleId: 'stablyai.quirky-theme' },
          resolvedCommit: null,
          contentHash: 'a'.repeat(64),
          consentFingerprint: 'reviewed',
          installedAt: 1
        }
      }
    } satisfies PluginLockfile

    expect(canRemoveInstalledPlugin(service, 'stablyai.quirky-theme', lock)).toBe(false)
  })
})

describe('plugin settings lifecycle authority', () => {
  it('refreshes from the main-process settings listener without renderer follow-up', () => {
    const listeners: ((updates: {
      pluginSystemEnabled?: boolean
      devPluginPaths?: string[]
    }) => void)[] = []
    const store = {
      onSettingsChanged: vi.fn((listener) => {
        listeners.push(listener)
        return vi.fn()
      })
    } as unknown as Store
    const service = {
      refresh: vi.fn().mockResolvedValue(undefined),
      onChanged: vi.fn(),
      approvals: { onChanged: vi.fn() }
    } as unknown as PluginService
    registerPluginHandlers(store, service)

    listeners.forEach((listener) => listener({ pluginSystemEnabled: false }))

    expect(service.refresh).toHaveBeenCalledOnce()
  })
})

describe('plugin approvals IPC', () => {
  const handler = (channel: string) => {
    const call = electronMocks.handle.mock.calls.find(([name]) => name === channel)
    if (!call) {
      throw new Error(`no handler for ${channel}`)
    }
    return call[1]
  }

  it('forgets a removed plugin’s decisions, view choices and switched-off views', async () => {
    let settings: Record<string, unknown> = {
      pluginApprovals: { 'lab.gone': { 'agent:a': {} }, 'lab.kept': { 'agent:a': {} } },
      chatViewByAgent: { one: 'lab.gone/board', two: 'lab.kept/board', three: 'builtin' },
      pluginViewsOff: { 'lab.gone/board': {}, 'lab.kept/board': {} }
    }
    const store = {
      onSettingsChanged: vi.fn(),
      getSettings: () => settings,
      updateSettings: (updates: Record<string, unknown>) => {
        settings = { ...settings, ...updates }
      }
    } as unknown as Store
    let removed = false
    const service = {
      options: {
        userDataPath: '/nonexistent-profile',
        getPluginConsents: () => ({}),
        getDisabledPlugins: () => []
      },
      whenReady: async () => {},
      refresh: async () => {},
      getDiscovered: () => (removed ? [] : [{ pluginKey: 'lab.gone', isDev: false }]),
      removePlugin: async () => {
        removed = true
      },
      onChanged: vi.fn(),
      approvals: { onChanged: vi.fn() }
    } as unknown as PluginService
    registerPluginHandlers(store, service)

    await handler('plugins:remove')({ sender: { id: 1 } }, { pluginKey: 'lab.gone' })

    expect(settings.pluginApprovals).toEqual({ 'lab.kept': { 'agent:a': {} } })
    expect(settings.chatViewByAgent).toEqual({ two: 'lab.kept/board', three: 'builtin' })
    expect(settings.pluginViewsOff).toEqual({ 'lab.kept/board': {} })
  })

  it('forgets the models approved for a removed plugin’s agents', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'quirky-plugin-models-'))
    const models = piDurableModelAccess(userDataPath)
    const approve = (pluginKey: string, more: { unattended?: boolean }) =>
      models.approve(pluginAgentId(pluginKey, 'agent'), 'Agent', {
        pluginKey,
        provider: 'custom',
        model: 'a-model',
        protocol: 'messages',
        endpoint: 'http://127.0.0.1:1',
        billing: 'flat',
        efforts: [],
        contextWindow: 100_000,
        maxOutputTokens: 4_096,
        ...more
      })
    approve('lab.gone', { unattended: true })
    approve('lab.kept', { unattended: true })
    const goesOnAlone = (pluginKey: string) =>
      models.allowsUnattended(pluginAgentId(pluginKey, 'agent'), 'custom/a-model')
    expect(goesOnAlone('lab.gone')).toBe(true)
    let removed = false
    const service = {
      options: {
        userDataPath,
        getPluginConsents: () => ({}),
        getDisabledPlugins: () => []
      },
      whenReady: async () => {},
      refresh: async () => {},
      getDiscovered: () => (removed ? [] : [{ pluginKey: 'lab.gone', isDev: false }]),
      removePlugin: async () => {
        removed = true
      },
      onChanged: vi.fn(),
      approvals: { onChanged: vi.fn() }
    } as unknown as PluginService
    const store = { onSettingsChanged: vi.fn(), getSettings: () => ({}), updateSettings: vi.fn() }
    registerPluginHandlers(store as unknown as Store, service)

    await handler('plugins:remove')({ sender: { id: 1 } }, { pluginKey: 'lab.gone' })

    expect(models.summary(pluginAgentId('lab.gone', 'agent'), 'Agent')).toMatchObject({
      models: [],
      unattended: false
    })
    expect([goesOnAlone('lab.gone'), goesOnAlone('lab.kept')]).toEqual([false, true])
    expect(approve('lab.gone', {})).toMatchObject({ models: { unattended: false } })
    expect(approve('lab.kept', {})).toMatchObject({ models: { unattended: true } })
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('lists and decides for the local desktop', async () => {
    const row = { pluginKey: 'lab.pibolt' }
    const decide = vi.fn(async () => row)
    const service = {
      whenReady: async () => {},
      onChanged: vi.fn(),
      approvals: { rows: async () => [row], decide, onChanged: vi.fn() }
    } as unknown as PluginService
    registerPluginHandlers({ onSettingsChanged: vi.fn() } as unknown as Store, service)

    await expect(handler('plugins:approvals')({})).resolves.toEqual([row])
    await expect(
      handler('plugins:decideApproval')({}, { pluginKey: 'lab.pibolt' })
    ).rejects.toThrow()
    expect(decide).not.toHaveBeenCalled()
    await expect(
      handler('plugins:decideApproval')(
        {},
        {
          pluginKey: 'lab.pibolt',
          subject: { kind: 'view', id: 'board' },
          reviewedFingerprint: 'sha256-view',
          decision: 'approve'
        }
      )
    ).resolves.toEqual({ kind: 'decided', row })
  })
})

describe('plugin chat view IPC', () => {
  const register = (settings: Record<string, unknown>) => {
    const whenReady = vi.fn(async () => {})
    electronMocks.handle.mockClear()
    registerPluginHandlers(
      {
        onSettingsChanged: vi.fn(),
        getSettings: () => settings,
        updateSettings: (updates: Record<string, unknown>) => Object.assign(settings, updates)
      } as unknown as Store,
      {
        whenReady,
        onChanged: vi.fn(),
        approvals: { onChanged: vi.fn() }
      } as unknown as PluginService
    )
    const invoke = (channel: string, args?: unknown) =>
      electronMocks.handle.mock.calls.find(([name]) => name === channel)![1]({}, args)
    return { invoke, whenReady }
  }

  afterEach(() => vi.unstubAllEnvs())

  it('lists no view while Chat is off or in plugin recovery', async () => {
    const off = register({ chatPluginEnabled: false })
    await expect(off.invoke('plugins:chatViews')).resolves.toEqual([])

    vi.stubEnv('QUIRKY_PLUGIN_RECOVERY', '1')
    const recovery = register({})
    await expect(recovery.invoke('plugins:chatViews')).resolves.toEqual([])
    expect(recovery.whenReady).not.toHaveBeenCalled()
  })

  it('tells the window whether it is in plugin recovery', async () => {
    expect(await register({}).invoke('plugins:chatViewsInRecovery')).toBe(false)

    vi.stubEnv('QUIRKY_PLUGIN_RECOVERY', '1')
    expect(await register({}).invoke('plugins:chatViewsInRecovery')).toBe(true)
  })

  it('turns a view back on by dropping only its off entry', async () => {
    const settings = { pluginViewsOff: { 'lab.a/board': {}, 'lab.b/board': {} } }

    await register(settings).invoke('plugins:turnOnChatView', 'lab.a/board')

    expect(settings.pluginViewsOff).toEqual({ 'lab.b/board': {} })
  })
})
