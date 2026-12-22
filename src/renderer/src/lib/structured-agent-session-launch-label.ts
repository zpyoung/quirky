import type { AgentType } from '../../../shared/agent-status-types'
import { isPluginAgentId } from '../../../shared/plugins/plugin-agent-id'
import { getAgentCatalog } from '@/lib/agent-catalog'
import { pluginAgentPresentation } from '@/lib/plugin-agent-directory'

/** A chat agent's name. A plugin's agent is named as `executionHostId` lists it. */
export function structuredAgentLabel(agent: AgentType, executionHostId?: string): string {
  if (isPluginAgentId(agent)) {
    return pluginAgentPresentation(agent, executionHostId).name
  }
  return getAgentCatalog().find((entry) => entry.id === agent)?.label ?? agent
}
