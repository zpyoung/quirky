import { fileURLToPath } from 'node:url'
import type { PluginEventName } from '../../shared/plugins/plugin-manifest'
import { PLUGIN_WORKSPACE_TERMINAL_LIMIT } from '../../shared/plugins/plugin-host-api'
import type { PluginHostRuntimeServices } from './plugin-host-methods'
import { PluginHostServiceError } from './plugin-host-method-bindings'
import { decideExternalUrl, isHttpUrl } from './plugin-external-url-policy'
import { PluginSecretsStore } from './plugin-secrets-store'
import { PluginKvStore } from './plugin-storage-store'
import type { TerminalInputKind } from '../../shared/terminal-input-kind'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { isRepoHidden } from '../../shared/hidden-projects'
import type { Repo } from '../../shared/repo-types'
import type { RuntimeRepoSelector } from '../runtime/runtime-repo-selector'

/** Structural subset of QuirkyRuntimeService exposed to plugin facade bindings. */
export type PluginRuntimeDelegate = {
  resolveActiveWorktreeContext(): Promise<{
    worktreeId: string
    path: string
    branch: string
    displayName: string
  } | null>
  listTerminals(
    worktreeSelector?: string,
    limit?: number,
    opts?: { includeVisualLayouts?: boolean }
  ): Promise<{ terminals: { handle: string; title: string | null }[] }>
  sendTerminal(
    handle: string,
    action: { text?: string; enter?: boolean },
    options: { inputKind: TerminalInputKind }
  ): Promise<{ accepted: boolean }>
  dispatchPluginNotification(input: {
    pluginId: string
    title: string
    body?: string
  }): Promise<{ delivered: boolean }>
  updateRepo?(
    selector: RuntimeRepoSelector,
    updates: { hiddenAt: number | null }
  ): Promise<Pick<Repo, 'hiddenAt'>>
  browserTabCreate?(params: {
    url?: string
    worktree?: string
    activate?: boolean
  }): Promise<{ browserPageId: string }>
  browserTabSwitch?(params: {
    focus?: boolean
    page?: string
    worktree?: string
  }): Promise<{ switched: number; browserPageId: string }>
}

/** Electron-side hooks injected by the caller so this module stays electron-free. */
export type PluginLinkHostHooks = {
  getWindowCount(): number
  openExternalUrl(url: string): Promise<void>
  /** Resolves to an error string, empty on success (Electron `shell.openPath`). */
  openPath(path: string): Promise<string>
}

// Why: bindings are rebuilt per host call, so tab ownership must outlive them.
const openedTabsByPlugin = new Map<string, Set<string>>()

function linkServices(
  delegate: PluginRuntimeDelegate,
  pluginKey: string,
  hooks: PluginLinkHostHooks
): Pick<PluginHostRuntimeServices, 'openBrowserTab' | 'focusBrowserTab' | 'openExternal'> {
  const requireWindow = (): void => {
    if (hooks.getWindowCount() === 0) {
      throw new PluginHostServiceError('unavailable', 'no window is available')
    }
  }
  const worktreeSelector = async (): Promise<string> => {
    const context = await delegate.resolveActiveWorktreeContext()
    if (!context) {
      throw new PluginHostServiceError('unavailable', 'no active workspace')
    }
    return `id:${context.worktreeId}`
  }
  return {
    openExternal: async (url) => {
      requireWindow()
      const decision = await decideExternalUrl(url)
      if (!decision.ok) {
        throw new PluginHostServiceError('url_not_allowed', 'url is not allowed')
      }
      if (isHttpUrl(decision.url)) {
        await hooks.openExternalUrl(decision.url)
        return
      }
      const failure = await hooks.openPath(fileURLToPath(decision.url))
      if (failure) {
        throw new PluginHostServiceError('unavailable', 'could not open the file')
      }
    },
    openBrowserTab: async (url, activate) => {
      if (!isHttpUrl(url)) {
        throw new PluginHostServiceError('url_not_allowed', 'url is not allowed')
      }
      requireWindow()
      const worktree = await worktreeSelector()
      if (!delegate.browserTabCreate) {
        throw new PluginHostServiceError('unavailable', 'browser tabs are not available')
      }
      const { browserPageId } = await delegate.browserTabCreate({ url, worktree, activate })
      const opened = openedTabsByPlugin.get(pluginKey) ?? new Set<string>()
      opened.add(browserPageId)
      openedTabsByPlugin.set(pluginKey, opened)
      return { tabId: browserPageId }
    },
    focusBrowserTab: async (tabId) => {
      if (!openedTabsByPlugin.get(pluginKey)?.has(tabId)) {
        return { focused: false }
      }
      requireWindow()
      if (!delegate.browserTabSwitch) {
        throw new PluginHostServiceError('unavailable', 'browser tabs are not available')
      }
      try {
        await delegate.browserTabSwitch({
          page: tabId,
          focus: true,
          worktree: await worktreeSelector()
        })
        return { focused: true }
      } catch (error) {
        if (error instanceof PluginHostServiceError) {
          throw error
        }
        openedTabsByPlugin.get(pluginKey)?.delete(tabId)
        return { focused: false }
      }
    }
  }
}

export function bindPluginHostServices(input: {
  delegate: PluginRuntimeDelegate
  pluginsDataDir: string
  secretsDataDir?: string
  subscribeEvents: (pluginKey: string, events: PluginEventName[]) => PluginEventName[]
  /** Link services are only provided when both the plugin identity and hooks are given. */
  links?: { pluginKey: string; hooks: PluginLinkHostHooks }
}): PluginHostRuntimeServices {
  const { delegate, pluginsDataDir, subscribeEvents, links } = input
  const secretsDataDir = input.secretsDataDir ?? pluginsDataDir
  const updateRepo = delegate.updateRepo?.bind(delegate)
  return {
    ...(links ? linkServices(delegate, links.pluginKey, links.hooks) : {}),
    ...(updateRepo
      ? {
          setProjectHidden: async (projectId: string, hidden: boolean) => {
            const updated = await updateRepo(
              { selector: `id:${projectId}`, hostId: LOCAL_EXECUTION_HOST_ID },
              { hiddenAt: hidden ? Date.now() : null }
            )
            return { hidden: isRepoHidden(updated) }
          }
        }
      : {}),
    resolveActiveWorktreeContext: async () => {
      const context = await delegate.resolveActiveWorktreeContext()
      if (!context) {
        return null
      }
      // Why: retain the internal id only for host-side terminal membership;
      // the public handler projects it out because it embeds provider paths.
      return {
        worktreeId: context.worktreeId,
        branch: context.branch,
        displayName: context.displayName
      }
    },
    listWorktreeTerminals: async (worktreeId) => {
      const result = await delegate.listTerminals(
        `id:${worktreeId}`,
        PLUGIN_WORKSPACE_TERMINAL_LIMIT,
        { includeVisualLayouts: false }
      )
      return result.terminals
        .slice(0, PLUGIN_WORKSPACE_TERMINAL_LIMIT)
        .map((terminal) => ({ id: terminal.handle }))
    },
    sendTerminalText: async (terminalId, action) => {
      const result = await delegate.sendTerminal(terminalId, action, { inputKind: 'driving' })
      return { accepted: result.accepted }
    },
    dispatchPluginNotification: (notification) => delegate.dispatchPluginNotification(notification),
    storage: {
      get: (key, itemKey) => new PluginKvStore(pluginsDataDir, key, 'storage.json').get(itemKey),
      set: (key, itemKey, value) =>
        new PluginKvStore(pluginsDataDir, key, 'storage.json').set(itemKey, value),
      delete: (key, itemKey) =>
        new PluginKvStore(pluginsDataDir, key, 'storage.json').delete(itemKey),
      keys: (key) => new PluginKvStore(pluginsDataDir, key, 'storage.json').keys()
    },
    secrets: {
      get: (key, itemKey) => new PluginSecretsStore(secretsDataDir, key).get(itemKey),
      set: (key, itemKey, value) => new PluginSecretsStore(secretsDataDir, key).set(itemKey, value),
      delete: (key, itemKey) => new PluginSecretsStore(secretsDataDir, key).delete(itemKey)
    },
    settings: {
      getAll: (key) => new PluginKvStore(pluginsDataDir, key, 'settings.json').getAll(),
      set: (key, itemKey, value) =>
        new PluginKvStore(pluginsDataDir, key, 'settings.json').set(itemKey, value)
    },
    subscribeEvents
  }
}
