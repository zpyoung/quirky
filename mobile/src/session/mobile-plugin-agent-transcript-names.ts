import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import { mobilePluginAgentName } from './mobile-host-agent-directory'

/** The items with a plugin agent's name in place of its id on each switch row, ready to project.
 *  The same array when no row names one. */
export function namePluginAgentsInSwitchItems(
  items: readonly AgentJournalRenderItem[]
): readonly AgentJournalRenderItem[] {
  let renamed = false
  const named = items.map((item) => {
    const { body } = item
    if (body.kind !== 'switch') {
      return item
    }
    const fromAgent = mobilePluginAgentName(body.fromAgent)
    const toAgent = mobilePluginAgentName(body.toAgent)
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
