import { isTuiAgent } from '../../shared/tui-agent-config'
import type { TuiAgent } from '../../shared/tui-agent'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'

/** A plugin's agent has no terminal program to run: it is only ever a chat. */
export function pluginAgentChatOnlyError(): OrchestrationError {
  return new OrchestrationError(
    'plugin_agent_chat_only',
    'A plugin agent only runs as a chat. Start it as a chat.'
  )
}

/** `agent` as one a terminal can run; anything else is refused and starts nothing. */
export function requireTerminalLaunchAgent(agent: string): TuiAgent {
  if (!isTuiAgent(agent)) {
    throw pluginAgentChatOnlyError()
  }
  return agent
}
