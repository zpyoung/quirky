import { rmSync } from 'node:fs'
import type { SFTPWrapper } from 'ssh2'

import type { AgentHookInstallState, AgentHookInstallStatus } from '../../shared/agent-hook-types'
import type { HermesConfig } from './hermes-config-yaml'
import {
  disablePlugin,
  enablePlugin,
  getConfigEnablement,
  installQuirkyStatusContent,
  parseHermesConfig,
  refreshProfileQuirkyStatusContent,
  removeQuirkyStatusContent,
  updateConfigContent
} from './hermes-config-yaml'
import {
  getConfigPath,
  getHermesHome,
  getPluginDir,
  getPluginFilesState,
  listManagedProfileHomes,
  readConfigFile,
  writeConfigFile,
  writePluginFiles
} from './hermes-home-filesystem'
import {
  HERMES_EVENTS,
  HERMES_PLUGIN_NAME,
  getPluginInitSource,
  getPluginManifest
} from './hermes-managed-plugin-source'
import { installHermesHooksRemote } from './hermes-remote-hook-install'

function buildStatus(configPath: string, config: HermesConfig): AgentHookInstallStatus {
  const pluginFiles = getPluginFilesState()
  const enablement = getConfigEnablement(config)
  const details = [
    pluginFiles.detail,
    enablement.detail,
    !enablement.enabled ? 'quirky-status is not enabled in Hermes config.yaml' : null,
    enablement.disabled ? 'quirky-status is disabled in Hermes config.yaml' : null
  ].filter((detail): detail is string => Boolean(detail))

  let state: AgentHookInstallState
  if (!pluginFiles.present && !enablement.enabled) {
    state = 'not_installed'
  } else if (
    pluginFiles.present &&
    pluginFiles.managed &&
    enablement.enabled &&
    !enablement.disabled
  ) {
    state = 'installed'
  } else {
    state = 'partial'
  }

  return {
    agent: 'hermes',
    state,
    configPath,
    managedHooksPresent: pluginFiles.present && pluginFiles.managed,
    detail: state === 'installed' || state === 'not_installed' ? null : details.join('; ')
  }
}

// Why: each named profile loads plugins and client_env_passthrough from its own home, so a copy there must track Quirky's.
function updateManagedProfiles(
  update: (content: string | null) => { content: string | null },
  onUpdated: (pluginDir: string) => void
): void {
  for (const home of listManagedProfileHomes()) {
    try {
      const configPath = getConfigPath(home)
      const parsed = readConfigFile(configPath)
      const next = parsed.ok ? update(parsed.content) : { content: null }
      if (!parsed.ok || next.content === null) {
        continue
      }
      // Config first: a failed write must not leave quirky-status enabled without its plugin.
      if (next.content !== parsed.content) {
        writeConfigFile(configPath, next.content)
      }
      onUpdated(getPluginDir(home))
    } catch (error) {
      console.warn(`[hermes] skipped profile ${home}:`, error)
    }
  }
}

export class HermesHookService {
  getStatus(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const parsed = readConfigFile(configPath)
    if (!parsed.ok) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: getPluginFilesState().managed,
        detail: `Could not parse Hermes config.yaml: ${parsed.detail}`
      }
    }
    return buildStatus(configPath, parsed.config)
  }

  install(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const pluginFiles = getPluginFilesState()
    const parsed = readConfigFile(configPath)
    if (!parsed.ok) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: pluginFiles.managed,
        detail: `Could not parse Hermes config.yaml: ${parsed.detail}`
      }
    }

    if (pluginFiles.error) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: pluginFiles.detail
      }
    }
    if (pluginFiles.unmanaged) {
      return buildStatus(configPath, parsed.config)
    }

    const next = installQuirkyStatusContent(parsed.content)
    if (next.content === null) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: getPluginFilesState().managed,
        detail: `Could not update Hermes config.yaml: ${next.detail ?? 'unknown error'}`
      }
    }
    writePluginFiles()
    if (next.content !== parsed.content) {
      writeConfigFile(configPath, next.content)
    }
    updateManagedProfiles(refreshProfileQuirkyStatusContent, writePluginFiles)
    return this.getStatus()
  }

  installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    return installHermesHooksRemote(sftp, remoteHome)
  }

  remove(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const parsed = readConfigFile(configPath)
    if (!parsed.ok) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: getPluginFilesState().managed,
        detail: `Could not parse Hermes config.yaml: ${parsed.detail}`
      }
    }
    const next = removeQuirkyStatusContent(parsed.content)
    if (next.content === null) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: getPluginFilesState().managed,
        detail: `Could not update Hermes config.yaml: ${next.detail ?? 'unknown error'}`
      }
    }
    if (next.content !== parsed.content) {
      writeConfigFile(configPath, next.content)
    }
    const pluginDir = getPluginDir()
    if (getPluginFilesState(pluginDir).managed) {
      rmSync(pluginDir, { recursive: true, force: true })
    }
    updateManagedProfiles(removeQuirkyStatusContent, (dir) =>
      rmSync(dir, { recursive: true, force: true })
    )
    return this.getStatus()
  }
}

export const hermesHookService = new HermesHookService()

export const _internals = {
  HERMES_PLUGIN_NAME,
  HERMES_EVENTS,
  getHermesHome,
  getPluginManifest,
  getPluginInitSource,
  parseHermesConfig,
  enablePlugin,
  disablePlugin,
  updateConfigContent
}
