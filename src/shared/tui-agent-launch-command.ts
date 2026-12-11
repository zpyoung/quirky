import {
  removeOverriddenAgentSessionArgs,
  resolveAgentSessionOptionLaunch
} from './agent-session-option-launch'
import { appendClaudeSuppressionFlags } from './fork-ask-question-tool/claude-suppression-flag-composition'
import type { SessionOptionValue } from './native-chat-session-options'
import { agentArgTerminatorIndex } from './agent-session-option-agent-args'
import { getTuiAgentLaunchCommand, TUI_AGENT_CONFIG } from './tui-agent-config'
import {
  planAgentCliArgsSuffix,
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'
import type { TuiAgent } from './tui-agent'
import { applyAgentLaunchPermissionArgs } from './agent-launch-picker-permissions'

const STARTUP_NO_UPDATE_ARGS: Partial<Record<TuiAgent, readonly string[]>> = {
  codex: ['-c', 'check_for_update_on_startup=false'],
  aider: ['--no-check-update', '--no-show-release-notes'],
  cursor: ['--disable-auto-update']
}

export type ResolvedAgentLaunchCommand =
  | {
      ok: true
      command: string
      commandWithoutSessionOptions: string
      appliedSessionOptions: Record<string, SessionOptionValue>
    }
  | { ok: false; error: string }

export function resolveAgentLaunchCommand(args: {
  agent: TuiAgent
  cmdOverrides: Partial<Record<TuiAgent, string>>
  platform: NodeJS.Platform
  shell: AgentStartupShell
  agentArgs?: string | null
  sessionOptions?: Record<string, SessionOptionValue>
  sessionOptionsOverrideAgentArgs?: boolean
  includeSessionOptionCatalogDefaults?: boolean
  isRemote?: boolean
  claudeSuppressionFlags?: string[] | null
  suppressStartupUpdatePrompt?: boolean
}): ResolvedAgentLaunchCommand {
  const override = args.cmdOverrides[args.agent]
  const command =
    override ||
    getTuiAgentLaunchCommand(TUI_AGENT_CONFIG[args.agent], args.platform, {
      isRemote: args.isRemote
    })
  const permission = args.sessionOptions?.permissionMode
  const agentArgs =
    permission === undefined
      ? args.agentArgs
      : applyAgentLaunchPermissionArgs(args.agent, permission, args.agentArgs ?? '')
  const suffix = planAgentCliArgsSuffix(agentArgs, args.shell)
  if (!suffix.ok) {
    return suffix
  }
  const trailingTokens = agentArgs?.trim()
    ? tokenizeStartupCommand(agentArgs.trim(), args.shell)
    : { ok: true as const, tokens: [], spans: [] }
  if (!trailingTokens.ok) {
    return { ok: false, error: `CLI arguments are invalid: ${trailingTokens.error}` }
  }
  const optionTokens = args.sessionOptionsOverrideAgentArgs
    ? removeOverriddenAgentSessionArgs(args.agent, args.sessionOptions, trailingTokens.tokens)
    : trailingTokens.tokens
  const resolvedOptions = resolveAgentSessionOptionLaunch(
    args.agent,
    args.sessionOptions,
    optionTokens,
    args.includeSessionOptionCatalogDefaults ?? !args.sessionOptionsOverrideAgentArgs
  )
  if (override && args.sessionOptionsOverrideAgentArgs) {
    const overrideTokens = tokenizeStartupCommand(override, args.shell)
    if (!overrideTokens.ok) {
      return { ok: false, error: `Agent command override is invalid: ${overrideTokens.error}` }
    }
    const commandOverrideOptions = resolveAgentSessionOptionLaunch(
      args.agent,
      args.sessionOptions,
      overrideTokens.tokens,
      false
    )
    if (
      Object.entries(resolvedOptions.appliedValues).some(
        ([key, value]) => commandOverrideOptions.appliedValues[key] !== value
      )
    ) {
      return {
        ok: false,
        error:
          'Agent command override conflicts with the requested launch preferences. Remove model or effort flags from the command override.'
      }
    }
  }
  const optionSuffix = resolvedOptions.args.map((arg) => quoteStartupArg(arg, args.shell)).join(' ')
  const commandWithoutSessionOptions = suffix.suffix ? `${command} ${suffix.suffix}` : command
  const commandWithOptions = optionSuffix ? `${command} ${optionSuffix}` : command
  const overrideTokens = args.sessionOptionsOverrideAgentArgs
    ? insertBeforeTerminator(args.agent, optionTokens, resolvedOptions.args)
    : []
  const commandWithOverrides = overrideTokens.length
    ? `${command} ${overrideTokens.map((token) => quoteStartupArg(token, args.shell)).join(' ')}`
    : command
  const updateFlags = args.suppressStartupUpdatePrompt
    ? STARTUP_NO_UPDATE_ARGS[args.agent]
    : undefined
  const commandWithSuppression = updateFlags
    ? `${command} ${insertBeforeTerminator(
        args.agent,
        args.sessionOptionsOverrideAgentArgs
          ? overrideTokens
          : [...resolvedOptions.args, ...optionTokens],
        updateFlags
      )
        .map((token) => quoteStartupArg(token, args.shell))
        .join(' ')}`
    : undefined
  return {
    ok: true,
    ...appendClaudeSuppressionFlags({
      agent: args.agent,
      shell: args.shell,
      override,
      command:
        commandWithSuppression ??
        (args.sessionOptionsOverrideAgentArgs
          ? commandWithOverrides
          : suffix.suffix
            ? `${commandWithOptions} ${suffix.suffix}`
            : commandWithOptions),
      commandWithoutSessionOptions,
      claudeSuppressionFlags: args.claudeSuppressionFlags,
      isRemote: args.isRemote
    }),
    appliedSessionOptions: resolvedOptions.appliedValues
  }
}

function insertBeforeTerminator(
  agent: TuiAgent,
  tokens: readonly string[],
  inserted: readonly string[]
): string[] {
  const terminator = agentArgTerminatorIndex(agent, tokens)
  return [...tokens.slice(0, terminator), ...inserted, ...tokens.slice(terminator)]
}
