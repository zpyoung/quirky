import { createContext, useContext, useSyncExternalStore } from 'react'
import {
  drawableMobileAgentIcon,
  mobileHostAgentsVersion,
  mobilePluginAgentName,
  mobilePluginAgentRow,
  subscribeMobileHostAgents
} from './mobile-host-agent-directory'

/** The host the screens below belong to; null outside a host route. */
export const MobileHostIdContext = createContext<string | null>(null)

/** A plugin agent's name under this host, kept current; null for any other agent. */
export function useMobilePluginAgentName(agentId: string | null | undefined): string | null {
  const hostId = useContext(MobileHostIdContext)
  const read = (): string | null => (agentId ? mobilePluginAgentName(agentId, hostId) : null)
  return useSyncExternalStore(subscribeMobileHostAgents, read, read)
}

/** A plugin agent's icon as an image source; null where the generic icon stands in. */
export function useMobilePluginAgentIcon(agentId: string): string | null {
  const hostId = useContext(MobileHostIdContext)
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
