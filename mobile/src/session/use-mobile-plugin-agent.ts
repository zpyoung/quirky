import { createContext, useContext, useSyncExternalStore } from 'react'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { WorkspaceServerContext } from '../transport/workspace-server-context'
import {
  drawableMobileAgentIcon,
  mobileHostAgentsVersion,
  mobilePluginAgentName,
  mobilePluginAgentRow,
  subscribeMobileHostAgents
} from './mobile-host-agent-directory'

/** The host the screens below belong to; null outside a host route. */
export const MobileHostIdContext = createContext<string | null>(null)

/** The key a workspace's chats keep their host's agents under: the paired host, or the server it
 *  relays, whose agents must not mix with the desktop's. */
export function useMobileAgentHostId(hostId: string | null | undefined): string | null {
  const server = useContext(WorkspaceServerContext)
  const executionHost = useWorkspaceExecutionHost()
  if (!hostId) {
    return null
  }
  return server ? `${hostId}|${executionHost}` : hostId
}

/** The same key for the screen being drawn. */
export function useMobileScreenAgentHostId(): string | null {
  return useMobileAgentHostId(useContext(MobileHostIdContext))
}

/** A plugin agent's name under this screen's host, or under `agentHostId` where the caller sits
 *  outside it, kept current; null for any other agent. */
export function useMobilePluginAgentName(
  agentId: string | null | undefined,
  agentHostId?: string | null
): string | null {
  const screenHostId = useMobileScreenAgentHostId()
  const hostId = agentHostId ?? screenHostId
  const read = (): string | null => (agentId ? mobilePluginAgentName(agentId, hostId) : null)
  return useSyncExternalStore(subscribeMobileHostAgents, read, read)
}

/** A plugin agent's icon as an image source; null where the generic icon stands in. */
export function useMobilePluginAgentIcon(agentId: string): string | null {
  const hostId = useMobileScreenAgentHostId()
  const read = (): string | null =>
    drawableMobileAgentIcon(mobilePluginAgentRow(agentId, hostId)?.icon)
  return useSyncExternalStore(subscribeMobileHostAgents, read, read)
}

/** Redraws a list that names several agents whenever a name or icon changes. */
export function useMobileHostAgentsVersion(): number {
  return useSyncExternalStore(
    subscribeMobileHostAgents,
    mobileHostAgentsVersion,
    mobileHostAgentsVersion
  )
}
