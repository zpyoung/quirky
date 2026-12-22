import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { isPluginAgentId } from '../../../shared/plugins/plugin-agent-id'
import type { TuiAgent } from '../../../shared/tui-agent'
import { isTuiAgent } from '../../../shared/tui-agent-config'
import { isTuiAgentEnabled } from '../../../shared/tui-agent-selection'
import { orderTabLaunchAgents } from '@/components/tab-bar/tab-agent-launch-options'

/** Built-in engines in their usual order, then plugin agents as their host listed them. */
export function orderChatEngines(
  defaultAgent: TuiAgent | 'blank' | null | undefined,
  engines: readonly StructuredAgentId[]
): StructuredAgentId[] {
  return [
    ...orderTabLaunchAgents(defaultAgent, engines.filter(isTuiAgent)),
    ...engines.filter(isPluginAgentId)
  ]
}

/** Whether the Agents settings leave this agent on; they cover built-in agents only. */
export function isChatAgentEnabled(
  agent: StructuredAgentId,
  disabled: Iterable<unknown> | null | undefined
): boolean {
  return !isTuiAgent(agent) || isTuiAgentEnabled(agent, disabled)
}
