import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { PluginHostListEntry, PluginHostPanel } from '../../../preload/api-types'

/** A panel contribution from an enabled plugin, flattened for sidebar use. */
export type ActivePluginPanel = PluginHostPanel & {
  pluginKey: string
  pluginName: string
}

export type ActivePluginCommand = PluginHostListEntry['commands'][number] & {
  pluginKey: string
  pluginName: string
}

export type PluginPanelsFetchStatus = 'idle' | 'loading' | 'ready' | 'error'
export type PluginPanelHealth = 'healthy' | 'error'

type PluginPanelsState = {
  plugins: PluginHostListEntry[]
  panelErrors: Record<string, true>
  fetchStatus: PluginPanelsFetchStatus
  fetchPlugins: () => Promise<void>
  setPlugins: (plugins: PluginHostListEntry[]) => void
  setPanelHealth: (tabKey: string, health: PluginPanelHealth) => void
}

let pluginListGeneration = 0
const PLUGIN_LIST_INITIAL_RETRY_MS = 250
const PLUGIN_LIST_MAX_RETRY_MS = 5000
const PLUGIN_LIST_MAX_ERRORED_RETRIES = 4
let pluginListErroredRetries = 0
let pluginListRetryDelayMs = PLUGIN_LIST_INITIAL_RETRY_MS
let pluginListFailureLogged = false
let pluginListRetryTimer: ReturnType<typeof setTimeout> | null = null

function clearPluginListRetryTimer(): void {
  if (pluginListRetryTimer) {
    clearTimeout(pluginListRetryTimer)
    pluginListRetryTimer = null
  }
}

function needsPluginListRetry(state: PluginPanelsState): boolean {
  return (
    state.fetchStatus === 'error' ||
    (pluginListErroredRetries < PLUGIN_LIST_MAX_ERRORED_RETRIES &&
      state.plugins.some((plugin) => plugin.status === 'errored'))
  )
}

function schedulePluginListRetry(generation: number): void {
  if (
    generation !== pluginListGeneration ||
    !needsPluginListRetry(usePluginPanelsStore.getState())
  ) {
    return
  }
  clearPluginListRetryTimer()
  const delayMs = pluginListRetryDelayMs
  pluginListRetryDelayMs = Math.min(delayMs * 2, PLUGIN_LIST_MAX_RETRY_MS)
  pluginListRetryTimer = setTimeout(() => {
    pluginListRetryTimer = null
    const state = usePluginPanelsStore.getState()
    if (generation === pluginListGeneration && needsPluginListRetry(state)) {
      if (state.fetchStatus === 'ready') {
        pluginListErroredRetries += 1
      }
      void state.fetchPlugins()
    }
  }, delayMs)
}

export const usePluginPanelsStore = create<PluginPanelsState>()((set, get) => ({
  plugins: [],
  panelErrors: {},
  fetchStatus: 'idle',
  fetchPlugins: async () => {
    const generation = ++pluginListGeneration
    clearPluginListRetryTimer()
    // Why: preload may predate the plugins namespace (web client pairing an
    // older desktop build); treat a missing bridge as "no plugins" fail-soft.
    const pluginsApi = window.api?.plugins
    if (!pluginsApi) {
      if (generation === pluginListGeneration) {
        pluginListErroredRetries = 0
        pluginListRetryDelayMs = PLUGIN_LIST_INITIAL_RETRY_MS
        pluginListFailureLogged = false
        set({ fetchStatus: 'ready', plugins: [], panelErrors: {} })
      }
      return
    }
    if (get().fetchStatus !== 'error') {
      set({ fetchStatus: 'loading' })
    }
    try {
      const plugins = await pluginsApi.list()
      if (generation === pluginListGeneration) {
        pluginListFailureLogged = false
        set((state) => ({
          plugins,
          fetchStatus: 'ready',
          panelErrors: retainInstalledPanelErrors(state.panelErrors, plugins)
        }))
        if (!plugins.some((plugin) => plugin.status === 'errored')) {
          pluginListErroredRetries = 0
          pluginListRetryDelayMs = PLUGIN_LIST_INITIAL_RETRY_MS
        }
        schedulePluginListRetry(generation)
      }
    } catch (error) {
      if (generation === pluginListGeneration) {
        if (!pluginListFailureLogged) {
          pluginListFailureLogged = true
          console.error('Failed to load plugins; retrying:', error)
        }
        // a failed authority refresh must unmount stale executable panel documents
        set({ plugins: [], panelErrors: {}, fetchStatus: 'error' })
        schedulePluginListRetry(generation)
      }
    }
  },
  setPlugins: (plugins) => {
    pluginListGeneration += 1
    pluginListErroredRetries = 0
    pluginListRetryDelayMs = PLUGIN_LIST_INITIAL_RETRY_MS
    pluginListFailureLogged = false
    clearPluginListRetryTimer()
    set((state) => ({
      plugins,
      fetchStatus: 'ready',
      panelErrors: retainInstalledPanelErrors(state.panelErrors, plugins)
    }))
  },
  setPanelHealth: (tabKey, health) => {
    set((state) => {
      const panelErrors = { ...state.panelErrors }
      if (health === 'error') {
        panelErrors[tabKey] = true
      } else {
        delete panelErrors[tabKey]
      }
      return { panelErrors }
    })
  }
}))

function retainInstalledPanelErrors(
  panelErrors: Readonly<Record<string, true>>,
  plugins: readonly PluginHostListEntry[]
): Record<string, true> {
  const installed = collectInstalledPluginTabKeys(plugins)
  return Object.fromEntries(
    Object.entries(panelErrors).filter(([tabKey]) => installed.has(tabKey))
  ) as Record<string, true>
}

let changeSubscriptionStarted = false

/** Kicks off the startup fetch and subscribes to main-process change pushes
 *  (install/remove/enable/dev-reload); safe to call repeatedly. */
export function ensurePluginPanelsLoaded(): void {
  const { fetchStatus, fetchPlugins } = usePluginPanelsStore.getState()
  if (fetchStatus === 'idle') {
    void fetchPlugins()
  }
  if (!changeSubscriptionStarted && window.api?.plugins?.onChanged) {
    changeSubscriptionStarted = true
    window.api.plugins.onChanged(() => {
      pluginListErroredRetries = 0
      pluginListRetryDelayMs = PLUGIN_LIST_INITIAL_RETRY_MS
      void usePluginPanelsStore.getState().fetchPlugins()
    })
  }
}

/** Panels of plugins the user enabled (consented + not disabled). `idle` and
 *  `restarting` still show panels — the panel itself never needs a worker. */
export function collectActivePluginPanels(plugins: PluginHostListEntry[]): ActivePluginPanel[] {
  return plugins
    .filter(
      (plugin) =>
        plugin.status === 'running' || plugin.status === 'restarting' || plugin.status === 'idle'
    )
    .flatMap((plugin) =>
      plugin.panels.map((panel) => ({
        ...panel,
        pluginKey: plugin.pluginKey,
        pluginName: plugin.name
      }))
    )
}

/** Tab keys of every installed plugin panel (any status) — used by the
 *  persisted-route normalizer to drop keys of uninstalled plugins while
 *  keeping keys that are merely disabled. */
export function collectInstalledPluginTabKeys(
  plugins: readonly PluginHostListEntry[]
): Set<string> {
  return new Set(plugins.flatMap((plugin) => plugin.panels.map((panel) => panel.tabKey)))
}

/** False for a moment after approval, until the host gives the approved plugin a generation. */
function canOpenPluginPanel(plugin: PluginHostListEntry): boolean {
  return Boolean(plugin.generation) && !plugin.needsReconsent
}

// A dialog needs no workspace, only a project the plugin is allowed to act on.
function commandContext(
  plugin: PluginHostListEntry,
  command: PluginHostListEntry['commands'][number]
): 'global' | 'worktree' {
  const { handler } = command
  const dialog = handler.type === 'panel' && handler.presentation === 'dialog'
  return dialog && !plugin.needsReconsent && plugin.projectScopes?.length
    ? 'global'
    : command.context
}

/** Commands that can run now; a shortcut offered earlier would swallow the key and then fail. */
export function collectActivePluginCommands(
  plugins: readonly PluginHostListEntry[]
): ActivePluginCommand[] {
  return plugins
    .filter(
      (plugin) =>
        plugin.status === 'running' || plugin.status === 'restarting' || plugin.status === 'idle'
    )
    .flatMap((plugin) =>
      plugin.commands
        .filter((command) => command.handler.type !== 'panel' || canOpenPluginPanel(plugin))
        .map((command) => ({
          ...command,
          context: commandContext(plugin, command),
          pluginKey: plugin.pluginKey,
          pluginName: plugin.name
        }))
    )
}

export function collectEditablePluginCommands(
  plugins: readonly PluginHostListEntry[]
): ActivePluginCommand[] {
  return plugins
    .filter((plugin) => ['running', 'restarting', 'idle', 'errored'].includes(plugin.status))
    .flatMap((plugin) =>
      plugin.commands.map((command) => ({
        ...command,
        pluginKey: plugin.pluginKey,
        pluginName: plugin.name
      }))
    )
}

/** Panel contributions of enabled plugins, loading the list on first use. */
export function usePluginPanels(): ActivePluginPanel[] {
  const plugins = usePluginPanelsStore((s) => s.plugins)
  useEffect(() => {
    ensurePluginPanelsLoaded()
  }, [])
  // Why: derive in useMemo (not the selector) so the store snapshot stays
  // referentially stable and doesn't retrigger useSyncExternalStore loops.
  return useMemo(() => collectActivePluginPanels(plugins), [plugins])
}

/** Commands of enabled plugins, sharing the authoritative plugin-list refresh. */
export function usePluginCommands(): ActivePluginCommand[] {
  const plugins = usePluginPanelsStore((state) => state.plugins)
  useEffect(() => {
    ensurePluginPanelsLoaded()
  }, [])
  return useMemo(() => collectActivePluginCommands(plugins), [plugins])
}

/** Enabled commands remain editable while a chord conflict has errored the
 * plugin, so a saved override can recover both conflicting plugins. */
export function useEditablePluginCommands(): ActivePluginCommand[] {
  const plugins = usePluginPanelsStore((state) => state.plugins)
  useEffect(() => {
    ensurePluginPanelsLoaded()
  }, [])
  return useMemo(() => collectEditablePluginCommands(plugins), [plugins])
}
