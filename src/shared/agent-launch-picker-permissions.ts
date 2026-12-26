import { agentChatPermissionModes, offeredChatPermissionModes } from './agent-chat-permission-mode'
import { removeAgentArgOption } from './agent-session-option-agent-args'
import { quoteStartupArg, tokenizeStartupCommand } from './tui-agent-startup-shell'
import {
  resolveTuiAgentLaunchArgs,
  resolveTuiAgentLaunchEnv,
  tuiAgentArgsBypassPermissions
} from './tui-agent-launch-defaults'
import {
  AUTO_TUI_AGENT_ARGS,
  hasConfigurableTuiAgentPermissions,
  resolveTuiAgentPermissionMode,
  YOLO_TUI_AGENT_ARGS,
  YOLO_TUI_AGENT_ENV
} from './tui-agent-permissions'
import type { GlobalSettings } from './global-settings-types'
import type { SessionStart } from './plugins/session-operations'
import type { TuiAgent } from './tui-agent'
import type { StructuredAgentId } from './agent-session-provider-handle'

export function isClaude(agent: StructuredAgentId): boolean {
  return agent === 'claude' || agent === 'claude-agent-teams'
}
const LAUNCH_MODE_LABELS: Readonly<Record<string, string>> = {
  plan: 'Plan',
  ask: 'Ask',
  'accept-edits': 'Accept edits',
  auto: 'Auto',
  'full-access': 'Full access'
}

export function launchPermissionChoices(
  agent: StructuredAgentId,
  chat: boolean,
  autoSupported: boolean,
  executionHostId?: string
) {
  const support = chat ? agentChatPermissionModes(agent, executionHostId) : null
  const values = chat
    ? support && offeredChatPermissionModes(support, autoSupported)
    : isClaude(agent)
      ? ['plan', 'ask', 'accept-edits', ...(autoSupported ? ['auto'] : []), 'full-access']
      : agent === 'codex'
        ? ['ask', 'auto', 'full-access']
        : null
  return values?.map((value) => ({ value, label: LAUNCH_MODE_LABELS[value] })) ?? []
}

export function terminalLaunchPermissionMode(agent: TuiAgent, args: string): string {
  if (tuiAgentArgsBypassPermissions(agent, args)) {
    return 'full-access'
  }
  if (args.trim() === AUTO_TUI_AGENT_ARGS[agent]) {
    return 'auto'
  }
  if (isClaude(agent)) {
    const parsed = tokenizeStartupCommand(args)
    if (parsed.ok) {
      if (
        removeAgentArgOption(
          'claude',
          parsed.tokens,
          ['--permission-mode'],
          (value) => value === 'plan'
        ).length < parsed.tokens.length
      ) {
        return 'plan'
      }
      if (
        removeAgentArgOption(
          'claude',
          parsed.tokens,
          ['--permission-mode'],
          (value) => value === 'acceptEdits'
        ).length < parsed.tokens.length
      ) {
        return 'accept-edits'
      }
    }
  }
  return 'ask'
}

const CLAUDE_FLAG_MODES = new Map<string | undefined, 'plan' | 'accept-edits' | 'auto'>([
  ['plan', 'plan'],
  ['acceptEdits', 'accept-edits'],
  ['auto', 'auto']
])

/** The mode a Claude command line's own flag names, or null when it names none of these. */
function claudePermissionFlag(
  commandLine: string
): 'plan' | 'accept-edits' | 'auto' | 'full-access' | null {
  const parsed = tokenizeStartupCommand(commandLine)
  const values: (string | undefined)[] = []
  removeAgentArgOption('claude', parsed.ok ? parsed.tokens : [], ['--permission-mode'], (value) => {
    values.push(value)
    return true
  })
  // Claude runs with the last one, but a bypass anywhere is never reported as less.
  return values.includes('bypassPermissions')
    ? 'full-access'
    : (CLAUDE_FLAG_MODES.get(values.at(-1)) ?? null)
}

/** The same, or null when the arguments say anything else as well. */
function onlyClaudePermissionFlag(args: string): ReturnType<typeof claudePermissionFlag> {
  const parsed = tokenizeStartupCommand(args)
  return parsed.ok && removeLaunchPermissionArgs('claude', parsed.tokens).length === 0
    ? claudePermissionFlag(args)
    : null
}

type TerminalPermissionSettings = Partial<
  Pick<GlobalSettings, 'agentDefaultArgs' | 'agentDefaultEnv' | 'agentCmdOverrides'>
>

function commandLineBypassesPermissions(agent: TuiAgent, commandLine: string): boolean {
  return (
    tuiAgentArgsBypassPermissions(agent, commandLine) ||
    (isClaude(agent) && claudePermissionFlag(commandLine) === 'full-access')
  )
}

/** Whether a launch gets full access in any mode: that replaces its flags, not an override or variable. */
export function launchSetupBypassesPermissions(
  agent: TuiAgent,
  settings: TerminalPermissionSettings
): boolean {
  const agentEnv = resolveTuiAgentLaunchEnv(agent, settings.agentDefaultEnv)
  const bypassEnv = Object.entries(YOLO_TUI_AGENT_ENV[agent] ?? {})
  return (
    commandLineBypassesPermissions(agent, settings.agentCmdOverrides?.[agent] ?? '') ||
    (bypassEnv.length > 0 && bypassEnv.every(([name, value]) => agentEnv[name] === value))
  )
}

/**
 * What a terminal launch with these settings may really do. `own-settings` when they don't say,
 * where `terminalLaunchPermissionMode` would guess that the agent asks.
 */
export function effectiveTerminalPermission(
  agent: TuiAgent,
  settings: TerminalPermissionSettings
): SessionStart['permissionMode'] {
  const agentArgs = resolveTuiAgentLaunchArgs(agent, settings.agentDefaultArgs)
  const agentEnv = resolveTuiAgentLaunchEnv(agent, settings.agentDefaultEnv)
  const override = settings.agentCmdOverrides?.[agent]?.trim() ?? ''
  if (
    commandLineBypassesPermissions(agent, agentArgs) ||
    launchSetupBypassesPermissions(agent, settings)
  ) {
    return 'full-access'
  }
  // Any other option can allow more than the mode says, such as `--allowedTools` or `--settings`.
  if (override) {
    return 'own-settings'
  }
  const args = agentArgs.trim()
  if (args) {
    return args === AUTO_TUI_AGENT_ARGS[agent]
      ? 'auto'
      : (isClaude(agent) && onlyClaudePermissionFlag(args)) || 'own-settings'
  }
  return hasConfigurableTuiAgentPermissions(agent) &&
    resolveTuiAgentPermissionMode({ agent, agentArgs, agentEnv }) === 'manual'
    ? 'ask'
    : 'own-settings'
}

/** Whether a terminal launch can be made to plan only, whatever these settings allow otherwise. */
export function canPlanInTerminal(agent: TuiAgent, settings: TerminalPermissionSettings): boolean {
  const override = settings.agentCmdOverrides?.[agent]?.trim() ?? ''
  return (
    launchPermissionChoices(agent, false, true).some(({ value }) => value === 'plan') &&
    tokenizeStartupCommand(resolveTuiAgentLaunchArgs(agent, settings.agentDefaultArgs)).ok &&
    tokenizeStartupCommand(override).ok &&
    !launchSetupBypassesPermissions(agent, settings)
  )
}

export function applyAgentLaunchPermissionArgs(
  agent: TuiAgent,
  permissionMode: unknown,
  args: string
): string {
  if (!launchPermissionChoices(agent, false, true).some(({ value }) => value === permissionMode)) {
    throw new Error(`Unsupported launch permission mode for ${agent}.`)
  }
  const parsed = tokenizeStartupCommand(args)
  if (!parsed.ok) {
    // Invalid CLI arguments cannot safely carry an explicit permission choice.
    throw new Error('Fix the agent’s CLI arguments before choosing a permission mode.')
  }
  const claude = isClaude(agent)
  const tokens = removeLaunchPermissionArgs(agent, parsed.tokens)
  const preset =
    permissionMode === 'full-access'
      ? YOLO_TUI_AGENT_ARGS[agent]
      : permissionMode === 'auto'
        ? AUTO_TUI_AGENT_ARGS[agent]
        : claude
          ? `--permission-mode ${permissionMode === 'accept-edits' ? 'acceptEdits' : permissionMode === 'plan' ? 'plan' : 'default'}`
          : '--ask-for-approval on-request --sandbox workspace-write'
  return [preset, ...tokens.map((token) => quoteStartupArg(token))].filter(Boolean).join(' ')
}

/** `tokens` without the flags a launch's own permission choice replaces, for Claude and Codex. */
export function removeLaunchPermissionArgs(agent: TuiAgent, tokens: readonly string[]): string[] {
  const claude = isClaude(agent)
  const parserAgent = claude ? 'claude' : agent
  const flags = claude ? ['--permission-mode'] : ['-a', '--ask-for-approval', '-s', '--sandbox']
  let kept = removeAgentArgOption(parserAgent, tokens, flags)
  const bareFlags = claude
    ? ['--dangerously-skip-permissions', '--allow-dangerously-skip-permissions']
    : ['--dangerously-bypass-approvals-and-sandbox', '--full-auto', '--approve-for-me']
  kept = removeAgentArgOption(parserAgent, kept, bareFlags, undefined, false)
  if (!claude) {
    kept = removeAgentArgOption(agent, kept, ['-c', '--config'], (value) =>
      /^(approval_policy|sandbox_mode|approvals_reviewer)\s*=/.test(value ?? '')
    )
  }
  return kept
}
