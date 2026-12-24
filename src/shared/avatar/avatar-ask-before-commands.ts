import { agentChatPermissionModes } from '../agent-chat-permission-mode'
import { removeLaunchPermissionArgs } from '../agent-launch-picker-permissions'
import { removeAgentArgOption } from '../agent-session-option-agent-args'
import { isChatProviderAgent } from '../chat-provider'
import { isPluginAgentId } from '../plugins/plugin-agent-id'
import type { TuiAgent } from '../tui-agent'
import {
  resolveTuiAgentLaunchArgs,
  tuiAgentArgsBypassPermissions
} from '../tui-agent-launch-defaults'
import { tokenizeStartupCommand } from '../tui-agent-startup-shell'

export type AskBeforeCommandsLaunch = {
  agent: string
  engine?: string
  surface?: 'chat' | 'terminal' | undefined
}

/** The parts of the host's agent launch settings an asking start depends on. */
export type AskBeforeCommandsSettings = {
  agentCmdOverrides?: Partial<Record<string, string>>
  agentDefaultArgs?: Partial<Record<string, string>>
}

type AskTerminalAgent = Extract<TuiAgent, 'claude' | 'claude-agent-teams' | 'codex'>

function askTerminalAgent(agent: string): agent is AskTerminalAgent {
  return agent === 'claude' || agent === 'claude-agent-teams' || agent === 'codex'
}

function agentName(agent: AskTerminalAgent): string {
  return agent === 'codex' ? 'Codex' : 'Claude'
}

/**
 * Why one start that asks before it runs commands can't keep that promise on the host whose
 * settings these are, or null when it can. The choice only ever adds checking: it refuses rather
 * than loosen settings that already check more, start an agent whose command override grants its
 * own access, or start a chat that can't ask.
 */
export function askBeforeCommandsRefusal(
  launch: AskBeforeCommandsLaunch,
  settings: AskBeforeCommandsSettings
): string | null {
  const provider = isChatProviderAgent(launch.agent)
  const agent = provider ? launch.engine : launch.agent
  if (agent === undefined) {
    return 'Name the chat’s agent: a chat that asks before it runs commands needs one that can ask.'
  }
  const mayBeChat =
    provider ||
    launch.surface === 'chat' ||
    (launch.surface === undefined && (isPluginAgentId(agent) || !askTerminalAgent(agent)))
  // plugin drivers vary by host and pi-rpc can't ask, so no plugin chat is trusted to
  if (
    mayBeChat &&
    (isPluginAgentId(agent) || agentChatPermissionModes(agent)?.modes.includes('ask') !== true)
  ) {
    return `${agent} chats can’t ask before they run commands, so nothing was started.`
  }
  if (provider || launch.surface === 'chat' || !askTerminalAgent(agent)) {
    return null
  }
  const override = settings.agentCmdOverrides?.[agent]
  if (override) {
    const tokens = tokenizeStartupCommand(override)
    if (
      !tokens.ok ||
      removeLaunchPermissionArgs(agent, tokens.tokens).length < tokens.tokens.length
    ) {
      return `The ${agentName(agent)} command override in Settings (${override}) sets its own permissions, which would win over asking, so nothing was started. Take those flags out of the override to start it asking.`
    }
  }
  const args = resolveTuiAgentLaunchArgs(agent, settings.agentDefaultArgs)
  if (checksMoreThanAsk(agent, args)) {
    return `The settings already start ${agentName(agent)} checking more than asking does (${args}), so nothing was started. Start it without permissionMode to keep them.`
  }
  return null
}

function checksMoreThanAsk(agent: AskTerminalAgent, args: string): boolean {
  const parsed = tokenizeStartupCommand(args)
  if (!parsed.ok || tuiAgentArgsBypassPermissions(agent, args)) {
    return false
  }
  if (agent !== 'codex') {
    // dontAsk refuses whatever isn't already allowed, so it checks more than asking does
    return (
      removeAgentArgOption(
        'claude',
        parsed.tokens,
        ['--permission-mode'],
        (value) => value === 'plan' || value === 'dontAsk'
      ).length < parsed.tokens.length
    )
  }
  const has = (flags: readonly string[], value: string, config: string): boolean =>
    removeAgentArgOption('codex', parsed.tokens, flags, (found) => found === value).length <
      parsed.tokens.length ||
    removeAgentArgOption('codex', parsed.tokens, ['-c', '--config'], (found) =>
      new RegExp(`^${config}\\s*=\\s*["']?${value}["']?$`).test(found ?? '')
    ).length < parsed.tokens.length
  const readOnly = has(['-s', '--sandbox'], 'read-only', 'sandbox_mode')
  const untrusted = has(['-a', '--ask-for-approval'], 'untrusted', 'approval_policy')
  const unsandboxed = has(['-s', '--sandbox'], 'danger-full-access', 'sandbox_mode')
  return readOnly || (untrusted && !unsandboxed)
}
