import { agentChatPermissionModes, offeredChatPermissionModes } from './agent-chat-permission-mode'
import { removeAgentArgOption } from './agent-session-option-agent-args'
import { quoteStartupArg, tokenizeStartupCommand } from './tui-agent-startup-shell'
import { tuiAgentArgsBypassPermissions } from './tui-agent-launch-defaults'
import { AUTO_TUI_AGENT_ARGS, YOLO_TUI_AGENT_ARGS } from './tui-agent-permissions'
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
