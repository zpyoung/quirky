import { applyAgentLaunchPermissionArgs } from './agent-launch-picker-permissions'
import {
  getAgentSessionOptionLaunchCatalog,
  removeOverriddenAgentSessionArgs,
  resolveAgentSessionOptionLaunch
} from './agent-session-option-launch'
import type { AgentLaunchOptionSelection } from './fork-automation-launch-settings/agent-launch-overrides'
import type { GlobalSettings } from './global-settings-types'
import type { TuiAgent } from './tui-agent'
import { resolveTuiAgentLaunchArgs } from './tui-agent-launch-defaults'
import { quoteStartupArg, tokenizeStartupCommand } from './tui-agent-startup-shell'

export type SourceControlTerminalSettings = Pick<
  GlobalSettings,
  'agentDefaultArgs' | 'agentLaunchDefaults'
>

/** Keep the recipe sparse. Only the terminal invocation gets materialized flags. */
export function resolveSourceControlTerminalArgs(
  agent: TuiAgent,
  rawArgs: string | null | undefined,
  selection: AgentLaunchOptionSelection | null | undefined,
  settings: SourceControlTerminalSettings | null | undefined,
  supportsModelOptions: boolean
): string | null | undefined {
  const defaults = supportsModelOptions ? settings?.agentLaunchDefaults?.[agent] : undefined
  const model = supportsModelOptions ? (selection?.model ?? defaults?.model) : undefined
  const defaultOptions =
    !selection?.model || selection.model === defaults?.model ? defaults?.optionValues : undefined
  const options = supportsModelOptions
    ? { ...defaultOptions, ...selection?.optionValues }
    : undefined
  const permission = selection?.optionValues?.permissionMode
  if (!model && options?.effort === undefined && permission === undefined) {
    return rawArgs
  }

  const raw =
    rawArgs === undefined
      ? resolveTuiAgentLaunchArgs(agent, settings?.agentDefaultArgs)
      : (rawArgs ?? '')
  const parsed = tokenizeStartupCommand(raw ?? '', 'posix')
  if (!parsed.ok) {
    // Let the launch planner reject malformed arguments rather than discard them or their mode.
    return raw
  }
  const values = model ? { ...options, model } : undefined
  const launchTokens =
    rawArgs === undefined && selection?.model && values
      ? removeOverriddenAgentSessionArgs(agent, values, parsed.tokens)
      : parsed.tokens
  const launchRaw =
    launchTokens.length === parsed.tokens.length
      ? raw
      : launchTokens.map((arg) => quoteStartupArg(arg, 'posix')).join(' ')
  const args = values
    ? resolveAgentSessionOptionLaunch(agent, values, launchTokens, false).args
    : []
  if (!model && options?.effort !== undefined) {
    const catalog = getAgentSessionOptionLaunchCatalog(agent)
    const effort = catalog?.unknownModelOptions?.find((option) => option.id === 'effort')
    if (
      effort?.apply.launchArgs &&
      !effort.apply.composedIntoModel &&
      (effort.apply.removeAgentArgs?.(parsed.tokens).length ?? parsed.tokens.length) ===
        parsed.tokens.length
    ) {
      args.push(...effort.apply.launchArgs(options.effort))
    }
  }
  // Explicit mode replaces conflicting flags even when they came from Agents defaults.
  const modeArgs =
    permission === undefined
      ? launchRaw
      : applyAgentLaunchPermissionArgs(agent, permission, launchRaw)
  return args.length > 0
    ? [args.map((arg) => quoteStartupArg(arg, 'posix')).join(' '), modeArgs]
        .filter(Boolean)
        .join(' ')
    : permission === undefined
      ? rawArgs
      : modeArgs
}
