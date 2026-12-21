import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import { mobilePluginAgentName } from './mobile-host-agent-directory'

/** The items with a plugin agent's name, as the chat's host gives it, in place of its id on each
 *  switch row, ready to project. The same array when no row names one. */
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
    return {
      ...item,
      body: { ...body, fromAgent: fromAgent ?? body.fromAgent, toAgent: toAgent ?? body.toAgent }
    }
  })
  return renamed ? named : items
}
