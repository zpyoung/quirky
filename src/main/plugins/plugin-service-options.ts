import type { PluginWorkerFactory } from './plugin-worker-manager'
import type { PluginLinkHostHooks } from './plugin-host-service-bindings'
import type { KeybindingOverrides } from '../../shared/keybindings'

export type PluginServiceOptions = {
  userDataPath: string
  hostVersion: string
  isPluginSystemEnabled: () => boolean
  getDisabledPlugins: () => string[]
  getPluginConsents: () => Record<string, string>
  getDevPluginPaths: () => string[]
  getKeybindings?: () => KeybindingOverrides
  hostEntryPath?: string
  workerFactory?: PluginWorkerFactory
  maxActiveWorkers?: number
  idleReapMs?: number
  /** Returns false when no window exists (headless). */
  openPanelInRenderer?: (pluginKey: string, panelId: string) => boolean
  /** Defaults to the login-shell environment capture. */
  resolveLoginShellEnv?: () => Promise<NodeJS.ProcessEnv>
  linkHooks?: PluginLinkHostHooks
  notifyServicesChanged?: (pluginKey: string, services: unknown[]) => void
}
