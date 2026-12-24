// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginHostListEntry } from '../../../preload/api-types'
import {
  collectActivePluginCommands,
  collectActivePluginPanels,
  collectEditablePluginCommands,
  usePluginPanelsStore
} from './plugin-panels'

function plugin(pluginKey: string): PluginHostListEntry {
  return {
    pluginKey,
    consentFingerprint: 'sha256-test',
    name: pluginKey,
    version: '1.0.0',
    publisher: 'quirky-samples',
    status: 'idle',
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    capabilities: [],
    panels: [],
    commands: [],
    hasWorker: false,
    restarts: 0
  }
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  usePluginPanelsStore.getState().setPlugins([])
  usePluginPanelsStore.setState({ plugins: [], panelErrors: {}, fetchStatus: 'idle' })
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('plugin panel list loading', () => {
  it('collects commands only from enabled plugin states', () => {
    const enabled = {
      ...plugin('quirky-samples.enabled'),
      commands: [
        {
          id: 'tasks',
          title: 'Tasks',
          context: 'global' as const,
          handler: { type: 'built-in' as const, action: 'view.tasks' },
          keybindings: [{ key: 'Mod+Alt+T', when: 'global' as const }]
        }
      ]
    }
    const pending = { ...enabled, pluginKey: 'quirky-samples.pending', status: 'pending' as const }

    expect(collectActivePluginCommands([enabled, pending])).toEqual([
      expect.objectContaining({
        pluginKey: enabled.pluginKey,
        pluginName: enabled.name,
        id: 'tasks'
      })
    ])
    expect(
      collectEditablePluginCommands([
        { ...enabled, status: 'errored' },
        pending,
        { ...enabled, status: 'disabled' }
      ])
    ).toEqual([expect.objectContaining({ pluginKey: enabled.pluginKey, id: 'tasks' })])
  })

  it('offers a panel command only once its plugin can open the panel', () => {
    const approved = {
      ...plugin('quirky-samples.notebook'),
      commands: [
        {
          id: 'compose',
          title: 'Write a note',
          context: 'worktree' as const,
          handler: { type: 'panel' as const, panelId: 'home' },
          keybindings: [{ key: 'Mod+Alt+J', when: 'worktree' as const }]
        }
      ]
    }

    expect(collectActivePluginCommands([approved])).toEqual([])
    expect(
      collectActivePluginCommands([{ ...approved, generation: 'g1', needsReconsent: true }])
    ).toEqual([])
    expect(collectActivePluginCommands([{ ...approved, generation: 'g1' }])).toEqual([
      expect.objectContaining({ pluginKey: approved.pluginKey, id: 'compose' })
    ])
  })

  it('bounds watchdog errors to installed panels and clears them on recovery', () => {
    const installed = {
      ...plugin('quirky-samples.current'),
      panels: [
        {
          id: 'dashboard',
          title: 'Dashboard',
          tabKey: 'plugin:quirky-samples.current/dashboard' as const
        }
      ]
    }
    usePluginPanelsStore.getState().setPlugins([installed])
    usePluginPanelsStore
      .getState()
      .setPanelHealth('plugin:quirky-samples.current/dashboard', 'error')
    expect(usePluginPanelsStore.getState().panelErrors).toEqual({
      'plugin:quirky-samples.current/dashboard': true
    })

    usePluginPanelsStore
      .getState()
      .setPanelHealth('plugin:quirky-samples.current/dashboard', 'healthy')
    expect(usePluginPanelsStore.getState().panelErrors).toEqual({})

    usePluginPanelsStore
      .getState()
      .setPanelHealth('plugin:quirky-samples.current/dashboard', 'error')
    usePluginPanelsStore.getState().setPlugins([])
    expect(usePluginPanelsStore.getState().panelErrors).toEqual({})
  })

  it('does not let an older request overwrite a newer plugin list', async () => {
    let resolveFirst!: (plugins: PluginHostListEntry[]) => void
    let resolveSecond!: (plugins: PluginHostListEntry[]) => void
    const list = vi
      .fn()
      .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveSecond = resolve)))
    vi.stubGlobal('window', { api: { plugins: { list } } })

    const first = usePluginPanelsStore.getState().fetchPlugins()
    const second = usePluginPanelsStore.getState().fetchPlugins()
    resolveSecond([plugin('quirky-samples.current')])
    await second
    resolveFirst([plugin('quirky-samples.stale')])
    await first

    expect(usePluginPanelsStore.getState().plugins.map((entry) => entry.pluginKey)).toEqual([
      'quirky-samples.current'
    ])
  })

  it('clears stale executable panels when the current list refresh fails', async () => {
    usePluginPanelsStore.setState({
      plugins: [plugin('quirky-samples.stale')],
      fetchStatus: 'ready'
    })
    vi.stubGlobal('window', {
      api: { plugins: { list: vi.fn().mockRejectedValue(new Error('transport failed')) } }
    })

    await usePluginPanelsStore.getState().fetchPlugins()

    expect(usePluginPanelsStore.getState()).toMatchObject({
      plugins: [],
      fetchStatus: 'error'
    })
  })

  it('recovers after a transient list failure and cancels further retries', async () => {
    vi.useFakeTimers()
    const list = vi
      .fn()
      .mockRejectedValueOnce(new Error('transport starting'))
      .mockResolvedValueOnce([plugin('quirky-samples.recovered')])
    vi.stubGlobal('window', { api: { plugins: { list } } })

    await usePluginPanelsStore.getState().fetchPlugins()
    expect(usePluginPanelsStore.getState().fetchStatus).toBe('error')

    await vi.advanceTimersByTimeAsync(250)

    expect(list).toHaveBeenCalledTimes(2)
    expect(usePluginPanelsStore.getState()).toMatchObject({
      fetchStatus: 'ready',
      plugins: [expect.objectContaining({ pluginKey: 'quirky-samples.recovered' })]
    })
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(list).toHaveBeenCalledTimes(2)
  })

  it.each(['rejection', 'activation error'] as const)(
    '"I expected only Roundtable to stop": recovers after %s without approval',
    async (failureKind) => {
      vi.useFakeTimers()
      const running = ['Issues', 'Pipelines', 'Workstreams'].map((name): PluginHostListEntry => ({
        ...plugin(`quirky.${name.toLowerCase()}`),
        name,
        status: 'running',
        generation: 'approved',
        panels: [{ id: 'home', title: name, tabKey: `plugin:quirky.${name.toLowerCase()}/home` }],
        commands: [
          {
            id: 'home',
            title: name,
            context: 'global',
            handler: { type: 'panel', panelId: 'home' },
            keybindings: []
          }
        ]
      }))
      const roundtable: PluginHostListEntry = {
        ...plugin('workday.roundtable'),
        name: 'Roundtable',
        status: 'pending',
        needsReconsent: true,
        panels: [{ id: 'home', title: 'Roundtable', tabKey: 'plugin:workday.roundtable/home' }],
        commands: [
          {
            id: 'home',
            title: 'Roundtable',
            context: 'global',
            handler: { type: 'panel', panelId: 'home' },
            keybindings: []
          }
        ]
      }
      const catalog = [...running, roundtable]
      usePluginPanelsStore.getState().setPlugins(catalog)
      const failure = new Error('simulated list rejection; original cause unknown')
      const erroredCatalog = [
        ...running.map((plugin): PluginHostListEntry => ({
          ...plugin,
          status: 'errored',
          error: 'plugin changed or is no longer approved'
        })),
        roundtable
      ]
      const list = vi.fn()
      for (let attempt = 0; attempt < 4; attempt++) {
        if (failureKind === 'rejection') {
          list.mockRejectedValueOnce(failure)
        } else {
          list.mockResolvedValueOnce(erroredCatalog)
        }
      }
      list.mockResolvedValue(catalog)
      vi.stubGlobal('window', { api: { plugins: { list } } })

      await usePluginPanelsStore.getState().fetchPlugins()
      for (const delayMs of [250, 500, 1000]) {
        const state = usePluginPanelsStore.getState()
        expect(state.fetchStatus).toBe(failureKind === 'rejection' ? 'error' : 'ready')
        expect(collectActivePluginPanels(state.plugins)).toEqual([])
        expect(collectActivePluginCommands(state.plugins)).toEqual([])
        expect(vi.getTimerCount()).toBe(1)
        await vi.advanceTimersByTimeAsync(delayMs)
      }
      expect(list).toHaveBeenCalledTimes(4)
      expect(usePluginPanelsStore.getState().fetchStatus).toBe(
        failureKind === 'rejection' ? 'error' : 'ready'
      )
      if (failureKind === 'rejection') {
        expect(console.error).toHaveBeenCalledExactlyOnceWith(
          'Failed to load plugins; retrying:',
          failure
        )
      } else {
        expect(console.error).not.toHaveBeenCalled()
      }

      await vi.advanceTimersByTimeAsync(2000)

      const state = usePluginPanelsStore.getState()
      expect(state.fetchStatus).toBe('ready')
      expect(collectActivePluginPanels(state.plugins).map((panel) => panel.title)).toEqual([
        'Issues',
        'Pipelines',
        'Workstreams'
      ])
      expect(collectActivePluginCommands(state.plugins).map((command) => command.title)).toEqual([
        'Issues',
        'Pipelines',
        'Workstreams'
      ])
      expect(state.plugins.find((entry) => entry.name === 'Roundtable')).toEqual(roundtable)
      expect(vi.getTimerCount()).toBe(0)

      list.mockRejectedValueOnce(failure)
      await state.fetchPlugins()
      expect(console.error).toHaveBeenCalledTimes(failureKind === 'rejection' ? 2 : 1)
      await vi.advanceTimersByTimeAsync(250)
      expect(usePluginPanelsStore.getState().fetchStatus).toBe('ready')
      expect(vi.getTimerCount()).toBe(0)
    }
  )
})
