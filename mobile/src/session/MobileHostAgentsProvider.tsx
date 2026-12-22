import { useEffect, type ReactNode } from 'react'
import { PLUGIN_AGENTS_RUNTIME_CAPABILITY } from '../../../src/shared/structured-agent-session-surface-capabilities'
import type { RpcClient } from '../transport/rpc-client'
import { loadStoredMobileHostAgents } from './mobile-host-agent-feed'
import { useMobileHostAgentFeed } from './use-mobile-host-agent-feed'
import { MobileHostIdContext } from './use-mobile-plugin-agent'

type Props = {
  hostId: string | undefined
  client: RpcClient | null
  hostCapabilities: readonly string[]
  children: ReactNode
}

/** Gives a host's screens its plugin agents' names and icons, and keeps them current. */
export function MobileHostAgentsProvider({ hostId, client, hostCapabilities, children }: Props) {
  useEffect(() => {
    if (hostId) {
      void loadStoredMobileHostAgents(hostId)
    }
  }, [hostId])
  return (
    <MobileHostIdContext.Provider value={hostId ?? null}>
      {hostCapabilities.includes(PLUGIN_AGENTS_RUNTIME_CAPABILITY) ? (
        <KeepHostAgentsCurrent hostId={hostId} client={client} />
      ) : null}
      {children}
    </MobileHostIdContext.Provider>
  )
}

// Its own component, so a new frame never redraws the screens beside it.
function KeepHostAgentsCurrent({
  hostId,
  client
}: {
  hostId: string | undefined
  client: RpcClient | null
}): null {
  useMobileHostAgentFeed(client, hostId, true)
  return null
}
