import { newChatPermissionModeForSettings } from '../../../shared/agent-chat-permission-mode'
import type { Automation } from '../../../shared/automations-types'
import { inheritAgentLaunchOptions } from '../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import type { GlobalSettings } from '../../../shared/global-settings-types'
import {
  getTuiAgentDefaultArgs,
  getTuiAgentDefaultEnv,
  resolveTuiAgentLaunchArgs,
  resolveTuiAgentLaunchEnv
} from '../../../shared/tui-agent-launch-defaults'
import { AUTO_TUI_AGENT_ARGS } from '../../../shared/tui-agent-permissions'

/** Only named launch presets cross this boundary; never export custom args, commands, or env. */
export function quirkydScheduleLaunchPolicy(
  automation: Automation,
  settings: GlobalSettings
): string | undefined {
  const { agentId } = automation
  if (settings.agentCmdOverrides?.[agentId]?.trim()) {
    return undefined
  }
  const mode = inheritAgentLaunchOptions(
    automation.launchOverrides,
    settings.agentLaunchDefaults?.[agentId]
  )?.optionValues?.permissionMode
  const effective =
    mode ??
    (automation.launchSurface === 'chat'
      ? newChatPermissionModeForSettings(agentId, settings)
      : undefined)
  if (
    effective != null &&
    effective !== 'ask' &&
    effective !== 'accept-edits' &&
    effective !== 'auto' &&
    effective !== 'plan'
  ) {
    return undefined
  }
  const args = resolveTuiAgentLaunchArgs(agentId, settings.agentDefaultArgs).trim()
  const env = Object.entries(resolveTuiAgentLaunchEnv(agentId, settings.agentDefaultEnv))
  const stockEnv = getTuiAgentDefaultEnv(agentId)
  const envMode =
    env.length === 0
      ? 'empty'
      : env.length === Object.keys(stockEnv).length &&
          env.every(([key, value]) => stockEnv[key] === value)
        ? 'stock'
        : undefined
  const argsMode =
    args === ''
      ? 'manual'
      : args === AUTO_TUI_AGENT_ARGS[agentId]
        ? 'auto'
        : args === getTuiAgentDefaultArgs(agentId)
          ? 'stock'
          : undefined
  if (!argsMode || !envMode) {
    return undefined
  }
  return `${automation.launchSurface ?? 'terminal'}:${effective || 'default'}:${argsMode}:${envMode}`
}
