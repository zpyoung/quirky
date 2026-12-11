import type { AgentStatusEntry } from '../../../../../shared/agent-status-types'
import { isMainAgentWorking } from '../../../../../shared/agent-transitions'

type TurnFields = Pick<AgentStatusEntry, 'state' | 'workingMode' | 'mainAgent'>

/**
 * True when a pane's main agent begins a new turn, which supersedes the completion or question
 * that pane last raised: the attention it asked for is no longer what the agent is doing.
 */
export function startsNewAgentTurn(previous: TurnFields | undefined, next: TurnFields): boolean {
  return isMainAgentWorking(next) && !(previous && isMainAgentWorking(previous))
}
