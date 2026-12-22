import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type { SwitchItemAgentNames } from '../../../src/shared/structured-agent-session-projection'
import { mobilePluginAgentName } from './mobile-host-agent-directory'

/** The items with each switch row's plugin agents named as the chat's host names them, ready to
 *  project. The same array when no row has one. */
export function namePluginAgentsInSwitchItems(
  items: readonly AgentJournalRenderItem[],
  agentHostId?: string | null
): readonly AgentJournalRenderItem[] {
  let renamed = false
  const named = items.map((item) => {
    const { body } = item
    if (body.kind !== 'switch') {
      return item
    }
    const fromAgent = mobilePluginAgentName(body.fromAgent, agentHostId)
    const toAgent = mobilePluginAgentName(body.toAgent, agentHostId)
    if (fromAgent === null && toAgent === null) {
      return item
    }
    renamed = true
    const names: SwitchItemAgentNames = {
      fromAgentName: fromAgent ?? undefined,
      toAgentName: toAgent ?? undefined
    }
    return { ...item, body: { ...body, ...names } }
  })
  return renamed ? named : items
}
