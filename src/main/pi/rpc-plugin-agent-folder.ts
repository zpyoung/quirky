import { homedir } from 'node:os'
import { join } from 'node:path'
import type { GlobalSettings } from '../../shared/global-settings-types'
import { nativeChatShellEnvironmentPolicy } from '../../shared/native-chat-shell-environment'
import { resolveTuiAgentLaunchEnv } from '../../shared/tui-agent-launch-defaults'
import {
  resolveHostAgentBaseEnvironment,
  structuredAgentBaseEnvironment
} from '../runtime/structured-agent-shell-environment'

type PluginPiFolderSettings = Pick<
  GlobalSettings,
  'agentDefaultEnv' | 'nativeChatInheritShellEnvironment' | 'nativeChatShellEnvironmentVariables'
>

// The default settings, until the host hands over its own.
let readSettings: () => PluginPiFolderSettings = () => ({})

export function installPluginPiFolderSettings(read: () => PluginPiFolderSettings): void {
  readSettings = read
}

/** The environment Settings gives the plugin agent `agent`. */
export function pluginPiSettingsEnv(agent: string): Record<string, string> {
  return resolveTuiAgentLaunchEnv(agent, readSettings().agentDefaultEnv)
}

/**
 * The Pi folder a plugin agent uses: the one its own environment names, else the one the login
 * shell names under the chat shell policy, else `~/.pi/agent`.
 */
export function pluginPiFolder(
  shellEnv: NodeJS.ProcessEnv,
  agentEnv: Readonly<Record<string, string | undefined>>
): string {
  const policy = nativeChatShellEnvironmentPolicy(readSettings())
  return (
    agentEnv.PI_CODING_AGENT_DIR?.trim() ||
    structuredAgentBaseEnvironment({ shellEnv, policy }).PI_CODING_AGENT_DIR?.trim() ||
    join(homedir(), '.pi', 'agent')
  )
}

/** `pluginPiFolder` over this host's login shell, for a caller that hasn't read it. */
export async function hostPluginPiFolder(
  agentEnv: Readonly<Record<string, string | undefined>>
): Promise<string> {
  return pluginPiFolder(await resolveHostAgentBaseEnvironment(readSettings()), agentEnv)
}
