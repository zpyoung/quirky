import { agentArgTerminatorIndex } from './agent-session-option-agent-args'
import { TUI_AGENT_CONFIG } from './tui-agent-config'
import type { TuiAgent } from './tui-agent'
import { findAgentExecutableIndex, isAgentExecutableToken } from './agent-resume-launch-command'
import { tokenizeStartupCommand } from './tui-agent-startup-shell'

/** Tokens the agent parses as its own options, or null when a separator must not be added. */
function agentOptionTokens(
  agent: TuiAgent,
  launchCommand: string,
  agentArgs: string | null | undefined
): readonly string[] | null {
  if (agent === 'claude' || agent === 'codex') {
    // the launch command carries the override, agentArgs and session args, so an override that
    // already ends options (`codex --`) gets no second `--`
    const launch = tokenizeStartupCommand(launchCommand)
    if (launch.ok) {
      const index = findAgentExecutableIndex(launch.tokens, (token) =>
        isAgentExecutableToken(token, agent)
      )
      if (index !== -1) {
        return launch.tokens.slice(index + 1)
      }
    }
    if (agent === 'claude') {
      // a wrapper that is not literally claude (Happy) can append its own flags after the
      // forwarded args, and a `--` before them would turn those flags into the prompt
      return null
    }
  }
  const parsed = tokenizeStartupCommand(agentArgs?.trim() ?? '')
  return parsed.ok ? parsed.tokens : []
}

/** The text to put between an argv launch command and its prompt. */
export function argvPromptSeparator(
  agent: TuiAgent,
  launchCommand: string,
  agentArgs: string | null | undefined
): string {
  const separator = TUI_AGENT_CONFIG[agent].argvPromptSeparator
  if (!separator) {
    return ''
  }
  // once options have ended, a second `--` becomes the prompt; a wrapper's own `--`
  // (`mise exec -- grok`) does not end the agent's options
  const tokens = agentOptionTokens(agent, launchCommand, agentArgs)
  if (!tokens || agentArgTerminatorIndex(agent, tokens) < tokens.length) {
    return ''
  }
  return ` ${separator}`
}
