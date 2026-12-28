import type { Automation } from '../../../shared/automations-types'
import {
  buildAutomationRunLaunchSettings,
  type AutomationRunLaunchSettings
} from '../../../shared/fork-automation-launch-settings/automation-run-launch-settings'
import {
  resolveAgentStartupPlanInputs,
  type AgentStartupSettings
} from '../../../shared/agent-startup-plan-inputs'
import { hasExtraAgentArgs } from '../../../shared/automation-extra-agent-args'
import { resolveTuiAgentLaunchArgs } from '../../../shared/tui-agent-launch-defaults'
import { isTuiAgent } from '../../../shared/tui-agent-config'
import type { AgentStartupShell } from '../../../shared/tui-agent-startup-shell'

/** Snapshot effective automation launch settings for a resolved execution host. */
export function resolveAutomationRunLaunchSettings(args: {
  automation: Automation
  settings: AgentStartupSettings
  platform: NodeJS.Platform
  isRemote: boolean
  /** The shell the launch's PTY will be, when the host resolved one. */
  shell?: AgentStartupShell
}): AutomationRunLaunchSettings | null {
  // Terminal launch snapshot only; a Pi-Bolt chat run snapshots its own structured
  // options in the chat dispatcher, so there is nothing terminal to record here.
  const agentId = args.automation.agentId
  if (!isTuiAgent(agentId)) {
    return null
  }
  const shell = args.shell ?? 'posix'
  const inheritedAgentArgs = resolveTuiAgentLaunchArgs(agentId, args.settings.agentDefaultArgs)
  let effectiveAgentArgs = inheritedAgentArgs
  if (hasExtraAgentArgs(args.automation.extraAgentArgs)) {
    try {
      effectiveAgentArgs =
        resolveAgentStartupPlanInputs({
          agent: agentId,
          settings: args.settings,
          platform: args.platform,
          isRemote: args.isRemote,
          shell,
          extraAgentArgs: args.automation.extraAgentArgs
        }).agentArgs ?? inheritedAgentArgs
    } catch {
      // the launch itself reports invalid extras; the snapshot keeps the inherited arguments
    }
  }
  return buildAutomationRunLaunchSettings({
    agentId,
    overrides: args.automation.launchOverrides,
    effectiveAgentArgs,
    agentArgsSource: hasExtraAgentArgs(args.automation.extraAgentArgs) ? 'explicit' : 'inherited',
    shell
  })
}
